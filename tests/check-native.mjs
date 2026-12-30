import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import FastBloomFilter from "fast-bloom-filter";

const native = createRequire(import.meta.url)(
	"../native/build/Release/filter.node",
);

test("direct string access agrees with the byte hash through the last partial word", async () => {
	const filter = await FastBloomFilter.create(32768, 7, {
		largeKeyPrefilter: true,
	});
	const reference = await FastBloomFilter.create(32768, 7);
	for (let i = 0; i < 16; i++) {
		const text = `z${"a".repeat(32768 + i)}\0\x7f`.slice(1);
		const bytes = Buffer.from(text);
		assert.equal(native.hashString(text), reference.prepare(bytes));
		filter.addString(text);
		reference.add(bytes);
		assert.ok(filter.has(bytes));
		assert.ok(filter.hasString(text));
	}
	assert.deepEqual(filter.export(), reference.export());
	filter.dispose();
	reference.dispose();
});

test("native UTF-8 digests agree with Node at vector, chunk and surrogate boundaries", async () => {
	const filter = await FastBloomFilter.create(65536, 10, {
		largeKeyPrefilter: true,
	});
	for (const block of [
		"a",
		"\x80",
		"é",
		"\u07ff",
		"\u0800",
		"漢",
		"\ud7ff",
		"\ue000",
		"\uffff",
		"🌲",
		"\ud800\udc00",
		"\udbff\udfff",
		"\ud800",
		"\udc00",
		"x🌲漢\udc00",
	]) {
		for (const length of [
			15, 16, 17, 31, 32, 63, 64, 127, 128, 239, 240, 241, 1365, 1366, 4095,
			4096, 4097, 8201, 32769,
		]) {
			const text = block
				.repeat(Math.ceil(length / block.length))
				.slice(0, length);
			const bytes = Buffer.from(text);
			const digest = filter.prepare(bytes);
			const direct = native.hashString(text);
			if (direct === undefined) assert.match(text, /^[\x80-\xff]+$/);
			else assert.equal(direct, digest);
			assert.equal(filter.prepare(text), digest);
			filter.addString(text);
			assert.ok(filter.has(bytes));
			assert.ok(filter.hasString(text));
		}
	}
	for (const cut of [7, 15, 16, 31, 63, 4095, 4096, 8191]) {
		const text = `${"x".repeat(cut)}🌲\ud800a\udc00${"漢".repeat(5000)}`;
		assert.equal(native.hashString(text), filter.prepare(Buffer.from(text)));
	}
	filter.dispose();
});

test("native calls handle a borrowed bitset without retaining its backing store", () => {
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
	const set = new Uint8Array(memory.buffer, 4, 1024);
	const key = new Uint8Array(17).fill(42);
	assert.equal(native.has(key, set, 7), false);
	assert.equal(native.add(key, set, 7), true);
	assert.equal(native.has("*".repeat(key.length), set, 7), true);
	memory.grow(1);
	assert.equal(native.add(key, set, 7), undefined);
	const next = new Uint8Array(memory.buffer, 4, 1024);
	assert.equal(native.has(key, next, 7), true);
	assert.equal(native.add(key, next, 0), undefined);
	assert.equal(native.add(key, next, 1025), undefined);
});

test("native UTF-8 conversion preserves distinct values in adjacent SIMD lanes", async () => {
	const filter = await FastBloomFilter.create(32768, 7);
	const runs = [
		[0, 0x7f],
		[0x80, 0x7ff],
		[0x800, 0xd7ff],
		[0xe000, 0xffff],
		[0x10000, 0x10ffff],
	];
	const pieces = runs.map(([lo, hi]) =>
		Array.from({ length: 4096 }, (_, i) =>
			String.fromCodePoint(lo + ((i * 104729) % (hi - lo + 1))),
		).join(""),
	);
	for (const text of [pieces.join(""), ...pieces.map((run) => `漢${run}🌲`)]) {
		const bytes = Buffer.from(text);
		assert.equal(native.hashString(text), filter.prepare(bytes));
		filter.addString(text);
		assert.ok(filter.has(bytes));
	}
	filter.dispose();
});

test("native operations share the WASM bitset across growth, prepared keys and import", async () => {
	const a = await FastBloomFilter.create(100003, 10);
	const b = await FastBloomFilter.create(100003, 10);
	const data = Buffer.alloc(65546, 0x71);
	for (const size of [
		8, 9, 16, 28, 40, 41, 64, 65, 127, 128, 240, 241, 4095, 4096, 65539,
	]) {
		const view = data.subarray(3, 3 + size);
		view.writeUInt32LE(size);
		const plain = Uint8Array.from(view);
		a.add(plain);
		b.addPrepared(b.prepare(view));
		assert.ok(a.hasPrepared(b.prepare(view)));
		assert.ok(b.has(plain));
		a.addMany(Buffer.alloc(2 * size, 0x41), size);
		b.addString("A".repeat(size));
		a.prepare("\x80".repeat(70000));
		assert.ok(a.has(view));
		assert.deepEqual(a.export(), b.export());
	}
	const restored = await FastBloomFilter.import(a.export());
	assert.ok(restored.has(data.subarray(3, 3 + 65539)));
	a.dispose();
	b.dispose();
	restored.dispose();
});
