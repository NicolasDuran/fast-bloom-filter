import assert from "node:assert/strict";
import test from "node:test";
import FastBloomFilter from "../src/bloomfilter.js";

const options = { largeKeyPrefilter: true };

test("the optional prefilter rejects absent keys even when the main bitset is full", async () => {
	const filter = await FastBloomFilter.create(32, 7, options);
	const original = await FastBloomFilter.create(32, 7);
	for (let i = 0; i < 80; i++) {
		filter.addString(String(i));
		original.addString(String(i));
	}
	const text = "a".repeat(4096);
	assert.ok(original.hasString(text));
	assert.equal(filter.hasString(text), false);
	assert.equal(filter.has(Buffer.from(text)), false);
	filter.addString(text);
	original.addString(text);
	assert.deepEqual(filter.export(), original.export());
	assert.ok(filter.has(Buffer.from(text)));
	const restored = await FastBloomFilter.import(filter.export());
	assert.ok(restored.hasString(text));
	// A snapshot contains only the main bitset. Prepared insertions also lack edges.
	const next = "b".repeat(4096);
	assert.ok(restored.hasString(next));
	assert.equal(filter.hasString(next), false);
	filter.addPrepared(filter.prepare(next));
	assert.ok(filter.hasString(next));
	assert.ok(filter.has(Buffer.from(next)));
	filter.dispose();
	original.dispose();
	restored.dispose();
});

test("matching edges still require the complete key and respect view offsets", async () => {
	const filter = await FastBloomFilter.createOptimal(1000, 0.001, options);
	const view = Buffer.alloc(65542, 0x61).subarray(3, -3);
	filter.add(view);
	view[32000]++;
	assert.equal(filter.has(view), false);
	assert.equal(filter.hasString(view.toString()), false);
	filter.addString(view.toString());
	assert.ok(filter.has(view));
	view[32000]--;
	assert.ok(filter.hasString(view.toString()));
	filter.dispose();
});

test("large key prefilter respects UTF-8 boundaries and every batch insertion path", async () => {
	const keys = [
		"a".repeat(4095),
		"b".repeat(4096),
		"c".repeat(4097),
		"d".repeat(65537),
		"漢".repeat(1366),
		`${"x".repeat(2048)}${"🌲".repeat(2048)}end`,
		`\udc00${"a".repeat(4095)}\ud800`,
		`prefix--${"é".repeat(4096)}--suffix`,
		`1234567🌲${"a".repeat(4096)}🌲1234567`,
		`12345678🌲${"a".repeat(4096)}🌲12345678`,
	];
	for (const source of ["string", "bytes", "array", "packed"]) {
		const filter = await FastBloomFilter.create(131072, 10, options);
		for (const text of keys) {
			const bytes = Buffer.from(text);
			switch (source) {
				case "string":
					filter.addString(text);
					break;
				case "bytes":
					filter.add(bytes);
					break;
				case "array":
					filter.addMany(["", text, "z"]);
					break;
				case "packed":
					filter.addMany(Buffer.concat([bytes, bytes]), bytes.length);
					break;
			}
			assert.ok(filter.hasString(text));
			assert.ok(filter.has(bytes));
			assert.ok(filter.hasPrepared(filter.prepare(text)));
			assert.deepEqual(filter.hasMany(bytes, bytes.length), Uint8Array.of(1));
		}
		assert.ok(filter.hasMany(keys).every(Boolean));
		filter.dispose();
	}
});

test("shared input disables early rejection, and reused instances start clean", async () => {
	const bytes = new Uint8Array(new SharedArrayBuffer(4096)).fill(0x61);
	const filter = await FastBloomFilter.create(32768, 7, options);
	filter.add(bytes);
	assert.ok(filter.hasString("a".repeat(4096)));
	filter.dispose();
	const next = await FastBloomFilter.create(32768, 7, options);
	next.addString("hello");
	assert.equal(next.has(bytes), false);
	next.dispose();
});
