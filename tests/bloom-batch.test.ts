import assert from "node:assert/strict";
import test from "node:test";
import FastBloomFilter from "../src/bloomfilter.js";

test("packed insertion sets exactly the same bits as individual byte keys", async () => {
	const expected = await FastBloomFilter.create(65600, 10);
	const actual = await FastBloomFilter.create(65600, 10);
	const data = Buffer.alloc(17 * 8192 + 3).subarray(3);
	for (let i = 0; i < data.length; i += 17) {
		data.writeUInt32LE(i, i);
		expected.add(data.subarray(i, i + 17));
	}
	actual.addMany(data, 17);
	assert.deepEqual(actual.export(), expected.export());
	assert.ok(actual.has(data.subarray(-17)));
	actual.dispose();
	expected.dispose();
});

test("packed lookups return one independent result byte per record in order", async () => {
	const filter = await FastBloomFilter.create(1 << 20, 7);
	const keys = new Uint8Array(4 * 18000);
	const view = new DataView(keys.buffer);
	for (let i = 0; i < keys.length; i += 4) {
		view.setUint32(i, i);
		if (i % 3 === 0) filter.add(keys.subarray(i, i + 4));
	}
	const before = keys.slice();
	const hits = filter.hasMany(keys, 4);
	assert.deepEqual(keys, before);
	assert.equal(hits.length, keys.length / 4);
	for (let i = 0; i < hits.length; i++) {
		assert.equal(hits[i], Number(filter.has(keys.subarray(4 * i, 4 * i + 4))));
	}
	const copy = hits.slice();
	filter.addMany(keys, 4);
	assert.ok(filter.hasMany(keys, 4).every((x) => x === 1));
	filter.dispose();
	assert.deepEqual(hits, copy);
});

test("bulk strings preserve UTF-8 boundaries and empty keys", async () => {
	const filter = await FastBloomFilter.create(1 << 19, 4);
	const reference = await FastBloomFilter.create(
		filter.bitCount,
		filter.hashCount,
	);
	const keys = Array.from({ length: 5000 }, (_, i) => `prefix/${i}`);
	keys.push("", "\ud800", "\udc00", "x\0y", "世界", "👋".repeat(20000));
	for (const key of keys) reference.addString(key);
	filter.addMany(keys);
	assert.deepEqual(filter.export(), reference.export());
	const lookups = [...keys, "🟠", "unknown", "\ud800\udc00"];
	assert.deepEqual(
		filter.hasMany(lookups),
		Uint8Array.from(lookups, (key) => Number(reference.hasString(key))),
	);
	assert.ok(filter.hasString("世界"));
	filter.dispose();
	reference.dispose();
});

test("validates the full batch before inserting and rejects invalid widths", async () => {
	const filter = await FastBloomFilter.create(65536, 7);
	const empty = filter.export();
	const keys = new Array(1025).fill("a");
	keys.push(null);
	assert.throws(() => filter.addMany(keys), /string/);
	for (const width of [0, -1, 1.5, 3, NaN, Infinity]) {
		assert.throws(() => filter.addMany(Buffer.alloc(8), width), /width/);
		assert.throws(() => filter.hasMany(Buffer.alloc(8), width), /width/);
	}
	// @ts-expect-error Packed data requires a width.
	assert.throws(() => filter.addMany(Buffer.alloc(4)), /width/);
	// @ts-expect-error String arrays cannot have a width.
	assert.throws(() => filter.hasMany(["a"], 1), /string array/);
	filter.addMany([]);
	filter.addMany(new Uint8Array(), 4);
	assert.deepEqual(filter.export(), empty);
	assert.deepEqual(filter.hasMany([]), new Uint8Array());
	assert.deepEqual(filter.hasMany(["a", "b"]), new Uint8Array(2));
	assert.deepEqual(filter.hasMany(Buffer.alloc(8), 4), new Uint8Array(2));
	filter.dispose();
	assert.throws(() => filter.addMany([]), /disposed/);
	assert.throws(() => filter.hasMany(Buffer.alloc(0), 1), /disposed/);
});

test("one-byte and large unaligned records work across batch boundaries", async () => {
	for (const width of [1, 8, 4095, 4096, 65539]) {
		const filter = await FastBloomFilter.create(65536, 12);
		const data = new Uint8Array(3 + 3 * width).subarray(3);
		data.fill(0x61, 0, width);
		data.fill(0x62, width, 2 * width);
		data.fill(0x63, 2 * width);
		filter.addString("b".repeat(width));
		assert.deepEqual(filter.hasMany(data, width), Uint8Array.of(0, 1, 0));
		filter.addMany(data, width);
		for (const char of "abc") {
			assert.ok(filter.hasString(char.repeat(width)));
			assert.ok(filter.hasPrepared(filter.prepare(char.repeat(width))));
		}
		filter.dispose();
	}
});

test("packed IDs preserve all probes across the grouped lookup boundaries", async () => {
	const data = Buffer.alloc(8 * 4096);
	for (let i = 0; i < data.length; i += 8) data.writeUInt32LE(i, i);
	for (const probes of [1, 3, 4, 5, 7, 10, 14, 15, 20]) {
		const reference = await FastBloomFilter.create(32768, probes);
		const filter = await FastBloomFilter.create(32768, probes);
		filter.addMany(data.subarray(0, data.length / 2), 8);
		for (let i = 0; i < data.length / 2; i += 8)
			reference.add(data.subarray(i, i + 8));
		assert.deepEqual(filter.export(), reference.export());
		// Check against an independent FBF2 bit walk, including false positives.
		const bits = reference.export().subarray(12);
		const mask = filter.hasMany(data, 8);
		for (let i = 0; i < mask.length; i++) {
			const key = data.subarray(i * 8, i * 8 + 8);
			const hash = reference.prepare(key);
			const step = Number(hash & 0xffff_ffffn) | 1;
			let h = Number(hash >> 32n);
			let expected = 1;
			for (let j = 0; j < probes; j++) {
				const bit = h >>> 17;
				expected &= bits[bit >>> 3] >>> (bit & 7);
				h = (h + step) >>> 0;
			}
			assert.equal(mask[i], expected);
			assert.equal(filter.has(key), Boolean(expected));
		}
		filter.dispose();
		reference.dispose();
	}
});
