import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import FastBloomFilter from "../src/bloomfilter.js";

let filter: FastBloomFilter;

describe("Correctness", () => {
	// Initialize once before tests in this block
	before(async () => {
		const totalBitCount = 10000;
		const hashCount = 4;
		filter = await FastBloomFilter.create(totalBitCount, hashCount);
	});
	after(async () => {
		filter.dispose();
	});

	test("should add and find an element", () => {
		const element = "test-element-1";
		assert.strictEqual(
			filter.hasString(element),
			false,
			"Element should not exist before being added",
		);
		filter.addString(element);
		assert.strictEqual(
			filter.hasString(element),
			true,
			"Element should exist after being added",
		);
	});

	test("should not find an element that was never added", () => {
		const element = "non-existent-element";
		assert.strictEqual(filter.hasString(element), false);
	});

	test("should preserve membership across separate has/add calls", () => {
		const element = "test-element-2";
		assert.strictEqual(
			filter.hasString(element),
			false,
			"Should return false for a new element",
		);
		filter.addString(element);
		assert.strictEqual(
			filter.hasString(element),
			true,
			"Should return true for an existing element",
		);
	});

	test("should handle different elements independently", () => {
		const elem1 = "independent-a";
		const elem2 = "independent-b";

		filter.addString(elem1);

		assert.strictEqual(filter.hasString(elem1), true, "Should find elem1");
		assert.strictEqual(filter.hasString(elem2), false, "Should not find elem2");
	});

	test("should support raw byte buffers", () => {
		const present = Uint8Array.from([0x00, 0x01, 0xfe, 0xff]);
		const absent = Uint8Array.from([0x00, 0x01, 0xfe, 0x7f]);

		assert.strictEqual(filter.has(present), false);
		filter.add(present);
		assert.strictEqual(filter.has(present), true);
		assert.strictEqual(filter.has(absent), false);
	});

	test("should support UTF-8 and empty-string keys", () => {
		const unicode = "héllø-世界";
		assert.strictEqual(filter.hasString(unicode), false);
		filter.addString(unicode);
		assert.strictEqual(filter.hasString(unicode), true);

		assert.strictEqual(filter.hasString(""), false);
		filter.addString("");
		assert.strictEqual(filter.hasString(""), true);
	});

	test("should reject operations after disposal", async () => {
		const disposed = await FastBloomFilter.create(128, 3);
		disposed.dispose();
		disposed.dispose();
		assert.throws(
			() => disposed.addString("after-dispose"),
			/Bloom filter has been disposed/,
		);
		assert.throws(
			() => disposed.hasString("after-dispose"),
			/Bloom filter has been disposed/,
		);
		assert.throws(() => disposed.export(), /Bloom filter has been disposed/);
	});
});

test("rejects non-byte inputs instead of silently hashing coerced bytes", async () => {
	const filter = await FastBloomFilter.create(256, 3);
	// @ts-expect-error JavaScript callers can pass an invalid key.
	assert.throws(() => filter.add("abc"), /Uint8Array/);
	// @ts-expect-error A Uint16Array would silently truncate each word.
	assert.throws(() => filter.has(new Uint16Array([256])), /Uint8Array/);
	// @ts-expect-error JavaScript callers can pass a non-string.
	assert.throws(() => filter.addString(42), /string/);
	// @ts-expect-error JavaScript callers can pass a non-string.
	assert.throws(() => filter.hasString({}), /string/);
	assert.equal(filter.has(new Uint8Array(3)), false);
	filter.dispose();
});

test("disposal and reuse keep different filters isolated", async () => {
	const first = await FastBloomFilter.create(256, 3);
	first.addString("first");
	first.dispose();
	const [a, b] = await Promise.all([
		FastBloomFilter.create(512, 7),
		FastBloomFilter.create(256, 3),
	]);
	for (const filter of [a, b]) {
		const bits = filter.export().subarray(12);
		assert.ok(bits.every((byte) => byte === 0));
	}
	a.addString("second");
	first.dispose();
	assert.throws(() => first.add(Buffer.from("second")), /disposed/);
	assert.throws(() => first.has(Buffer.from("second")), /disposed/);
	assert.equal(b.hasString("second"), false);
	assert.equal(a.hasString("second"), true);
	a.dispose();
	b.dispose();
});

test("uses UTF-8 bytes for large strings, surrogate pairs and unpaired surrogates", async () => {
	const filter = await FastBloomFilter.create(16384, 5);
	for (const text of ["", "a\0b", "\ud800", "🔎", "漢字☀".repeat(20000)]) {
		const bytes = Buffer.from(text);
		filter.addString(text);
		assert.equal(filter.has(bytes), true);
	}
	const big = "👋".repeat(80000);
	filter.add(Buffer.from(big));
	assert.equal(filter.hasString(big), true);
	assert.equal(filter.hasString("a\0b"), true);
	filter.dispose();
});

test("a prepared key is reusable across filters and captures bytes at preparation", async () => {
	const source = await FastBloomFilter.create(2048, 3);
	const bytes = Buffer.from("café-😀");
	const key = source.prepare(bytes);
	assert.equal(key, source.prepare("café-😀"));
	bytes.fill(0);
	source.dispose();
	const filter = await FastBloomFilter.create(65536, 10);
	const reference = await FastBloomFilter.create(65536, 10);
	reference.addString("café-😀");
	assert.equal(filter.hasPrepared(key), false);
	filter.addPrepared(key);
	assert.equal(filter.hasPrepared(key), true);
	assert.equal(filter.hasString("café-😀"), true);
	assert.deepEqual(filter.export(), reference.export());
	filter.dispose();
	reference.dispose();
	assert.throws(() => filter.prepare("x"), /disposed/);
	assert.throws(() => filter.hasPrepared(key), /disposed/);
	assert.throws(() => filter.addPrepared(key), /disposed/);
});

test("rejects prepared keys that would wrap or coerce at the WASM boundary", async () => {
	const filter = await FastBloomFilter.create(512, 3);
	for (const invalid of [-1n, 2n ** 64n, "1", false]) {
		// @ts-expect-error Runtime callers might supply an invalid digest.
		assert.throws(() => filter.addPrepared(invalid), /prepared key/i);
		// @ts-expect-error Runtime callers might supply an invalid digest.
		assert.throws(() => filter.hasPrepared(invalid), /prepared key/i);
	}
	assert.ok(
		filter
			.export()
			.subarray(12)
			.every((byte) => byte === 0),
	);
	filter.dispose();
});

test("short string operations preserve UTF-8 bytes at each character position", async () => {
	const filter = await FastBloomFilter.create(1 << 19, 7);
	const reference = await FastBloomFilter.create(
		filter.bitCount,
		filter.hashCount,
	);
	for (let length = 0; length <= 42; length++) {
		for (const char of ["x", "\x7f", "\x80", "\u0100", "\ud800", "🦋"]) {
			for (let i = 0; i <= length; i++) {
				const s = "a".repeat(i) + char + "z".repeat(length - i);
				const bytes = Buffer.from(s);
				assert.equal(filter.hasString(s), reference.has(bytes));
				filter.addString(s);
				reference.add(bytes);
				assert.ok(filter.hasString(s));
				assert.equal(filter.prepare(s), filter.prepare(bytes));
			}
		}
	}
	assert.deepEqual(filter.export(), reference.export());
	filter.dispose();
	reference.dispose();
});

test("eight-byte IDs agree with the general hash path for bytes and UTF-8", async () => {
	const filter = await FastBloomFilter.create(32768, 7);
	const reference = await FastBloomFilter.create(
		filter.bitCount,
		filter.hashCount,
	);
	const view = Buffer.from([
		42, 0x80, 0x41, 0, 0xff, 1, 0, 0x7f, 0x81,
	]).subarray(1);
	filter.add(view);
	reference.addPrepared(reference.prepare(view));
	assert.ok(filter.has(view));
	for (const text of [
		"abcdefgh",
		"\0\x7f123456",
		"abc☀defg",
		"abcd\u0100fgh",
		"ab\ud800defgh",
	]) {
		filter.addString(text);
		reference.addPrepared(reference.prepare(text));
		assert.ok(filter.hasString(text));
		assert.ok(filter.has(Buffer.from(text)));
	}
	assert.deepEqual(filter.export(), reference.export());
	filter.dispose();
	reference.dispose();
});

test("UTF-8 at the end of WASM memory never hashes a partial character", async () => {
	// Choose the bitset so that exactly 128 bytes of scratch space remain.
	const { readFile } = await import("node:fs/promises");
	const bytes = await readFile(
		new URL("../src/wasm/core.wasm", import.meta.url),
	);
	const { instance } = await WebAssembly.instantiate(new Uint8Array(bytes));
	const { memory, __heap_base } = instance.exports;
	const end = (memory as WebAssembly.Memory).buffer.byteLength;
	const start = (__heap_base as WebAssembly.Global<"i32">).value;
	for (const suffix of ["é", "漢", "🦋", "\ud800"]) {
		for (let free = 0; free <= 4; free++) {
			const filter = await FastBloomFilter.create((end - start - 128) * 8, 7);
			const key = "a".repeat(128 - free) + suffix;
			filter.addString(key);
			assert.ok(filter.has(Buffer.from(key)));
			assert.equal(filter.prepare(key), filter.prepare(Buffer.from(key)));
			filter.dispose();
		}
	}
});

test("scalar byte calls reread mutated views, including the middle of large keys", async () => {
	for (const size of [4, 7, 8, 9, 15, 16, 28, 4096, 131072]) {
		const filter = await FastBloomFilter.create(32768, 10);
		const data = Buffer.alloc(size + 6, 42).subarray(3, size + 3);
		filter.add(data);
		for (const index of [0, size >>> 1, size - 1]) {
			data[index]++;
			assert.equal(filter.has(data), false);
			filter.add(data);
			assert.equal(filter.has(Buffer.from(data)), true);
		}
		filter.dispose();
	}
});
