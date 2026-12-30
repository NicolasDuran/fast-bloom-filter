import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Small, fixed workloads. Use a separate process for each build.
const args = process.argv.slice(2);
const individual = args.includes("--individual");
const prefilter = args.includes("--prefilter");
const unicode = args.includes("--unicode");
const build = args.find((arg) => !arg.startsWith("--"));
const entry = build
	? pathToFileURL(resolve(build))
	: new URL("../dist/index.js", import.meta.url);
const { default: Filter } = await import(entry);
const count = 8192;
const warmups = 12;
const samples = 9;
const short = Array.from(
	{ length: count },
	(_, i) => `uid:${i.toString(16).padStart(4, "0")}`,
);
const other = short.map((key) => `mid:${key.slice(4)}`);
const paths = short.map((key) => `users/${key.slice(4)}/events/2026-01-01`);
const absent = paths.map((key) => `admin/${key.slice(6)}`);
const buffers = short.map((s) => Buffer.from(s));
const missing = other.map((s) => Buffer.from(s));
const large = Array.from({ length: 16 }, (_, i) => Buffer.alloc(128 * 1024, i));
const unseen = large.map((_, i) => Buffer.alloc(128 * 1024, i + large.length));

const strings = {
	insert(f, keys) {
		for (let i = 0; i < keys.length; i++) f.addString(keys[i]);
	},
	lookup(f, keys) {
		const mask = new Uint8Array(keys.length);
		for (let i = 0; i < keys.length; i++)
			mask[i] = Number(f.hasString(keys[i]));
		return mask;
	},
};
const bytes = {
	insert(f, keys) {
		for (let i = 0; i < keys.length; i++) f.add(keys[i]);
	},
	lookup(f, keys) {
		const mask = new Uint8Array(keys.length);
		for (let i = 0; i < keys.length; i++) mask[i] = Number(f.has(keys[i]));
		return mask;
	},
};
const batchStrings = Filter.prototype.addMany
	? {
			insert: (f, keys) => f.addMany(keys),
			lookup: (f, keys) => f.hasMany(keys),
		}
	: strings;
const packed = Filter.prototype.addMany
	? {
			insert: (f, data) => f.addMany(data, 8),
			lookup: (f, data) => f.hasMany(data, 8),
		}
	: {
			insert(f, data) {
				for (let i = 0; i < data.length; i += 8) f.add(data.subarray(i, i + 8));
			},
			lookup(f, data) {
				const mask = new Uint8Array(data.length / 8);
				for (let i = 0; i < data.length; i += 8)
					mask[i / 8] = Number(f.has(data.subarray(i, i + 8)));
				return mask;
			},
		};
const prepared = Filter.prototype.prepare
	? {
			prepare: (f, keys) => keys.map((key) => f.prepare(key)),
			insert(f, keys) {
				for (let i = 0; i < keys.length; i++) f.addPrepared(keys[i]);
			},
			lookup(f, keys) {
				const mask = new Uint8Array(keys.length);
				for (let i = 0; i < keys.length; i++)
					mask[i] = Number(f.hasPrepared(keys[i]));
				return mask;
			},
		}
	: bytes;

async function measure(
	name,
	ops,
	keys,
	negatives,
	{ n = keys.length, reuse = 1, probes = 10, bits = 131072 } = {},
) {
	const results = [[], [], []];
	for (let round = -warmups; round < samples; round++) {
		// Limit the number of uncollected large WASM memories between samples.
		if (bits >= 2 ** 24 && round % 4 === 0) globalThis.gc?.();
		const elapsed = [0, 0, 0];
		let inserts = keys,
			hits = keys,
			misses = negatives;
		// Keep only one live filter. Each operation pays for its own
		// preparation once per set of filters, even for known hits.
		for (let i = 0; i < reuse; i++) {
			const f = await Filter.create(bits, probes, {
				largeKeyPrefilter: prefilter,
			});
			const start = performance.now();
			if (!i && ops.prepare) inserts = ops.prepare(f, keys);
			ops.insert(f, inserts);
			const inserted = performance.now();
			if (!i && ops.prepare) hits = ops.prepare(f, keys);
			const positive = ops.lookup(f, hits);
			const queried = performance.now();
			if (!i && ops.prepare) misses = ops.prepare(f, negatives);
			const negative = ops.lookup(f, misses);
			const done = performance.now();
			elapsed[0] += inserted - start;
			elapsed[1] += queried - inserted;
			elapsed[2] += done - queried;
			f.dispose();
			assert.equal(positive.length, n);
			assert.ok(positive.every((v) => v === 1));
			assert.equal(negative.length, n);
			assert.ok(negative.reduce((sum, v) => sum + v, 0) < n * 0.01);
		}
		if (round >= 0) {
			for (let j = 0; j < results.length; j++)
				results[j].push((elapsed[j] * 1e6) / (n * reuse));
		}
	}
	const medians = results.map((arr) =>
		arr.sort((a, b) => a - b)[Math.floor(samples / 2)].toFixed(1),
	);
	console.log(name.padEnd(27), ...medians.map((x) => x.padStart(8)));
}

console.log(`${process.version} • median ns/key • ${entry.pathname}`);
if (prefilter) console.log("Requested large-key prefilter");
console.log("Workload                      insert      hit     miss");
if (unicode) {
	// Match UTF-16 lengths across scripts. UTF-8 byte lengths differ.
	for (const [label, piece] of [
		["ASCII", "A"],
		["Latin-1", "é"],
		["CJK", "漫画"],
		["Mixed", "名字Alice / 你好 ! abcdef😄"],
		["Emoji", "🐘"],
	]) {
		const body = piece.repeat(Math.floor(131072 / piece.length));
		const keys = Array.from({ length: 6 }, (_, i) => `${i}${body}`);
		const misses = keys.map((_, i) => `${String.fromCharCode(65 + i)}${body}`);
		await measure(label, strings, keys, misses);
	}
} else {
	await measure("8 B strings", strings, short, other);
	await measure("28 B strings", strings, paths, absent);
	await measure("8 B individual buffers", bytes, buffers, missing);
	if (individual) {
		await measure(
			"28 B buffers",
			bytes,
			paths.map((s) => Buffer.from(s)),
			absent.map((s) => Buffer.from(s)),
		);
		const ascii = large.map((b) => b.toString("latin1"));
		await measure(
			"128 KiB ASCII strings",
			strings,
			ascii,
			unseen.map((b) => b.toString("latin1")),
		);
		// Force the same sampled bytes on every miss. The full hash must
		// distinguish the keys regardless of whether the prefilter is enabled.
		const similar = large.map((b, i) => {
			const copy = Buffer.from(b);
			copy[(b.length >>> 1) + i] ^= 0x40;
			return copy;
		});
		await measure(
			"128 KiB ASCII, same edges",
			strings,
			ascii,
			similar.map((b) => b.toString("latin1")),
		);
		await measure("128 KiB buffers, same edges", bytes, large, similar);
	} else {
		await measure("28 B string batches", batchStrings, paths, absent);
		const records = Buffer.concat(buffers);
		const absentRecords = Buffer.concat(missing);
		await measure("8 B packed records", packed, records, absentRecords, {
			n: count,
		});
		await measure("8 B packed, 4 probes", packed, records, absentRecords, {
			n: count,
			probes: 4,
		});
	}
	await measure("128 KiB buffers", bytes, large, unseen);
	await measure(
		"2 MiB buffers",
		bytes,
		[Buffer.alloc(2 ** 21, 1), Buffer.alloc(2 ** 21, 2)],
		[Buffer.alloc(2 ** 21, 3), Buffer.alloc(2 ** 21, 4)],
	);
	if (!individual)
		await measure("128 KiB across 8 filters", prepared, large, unseen, {
			reuse: 8,
		});
	await measure("8 B buffers, 2 MiB bitset", bytes, buffers, missing, {
		bits: 2 ** 24,
	});
}
console.log(
	"Peak RSS (MiB)",
	(process.resourceUsage().maxRSS / 1024).toFixed(1),
);
