import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import ESMFilter from "fast-bloom-filter";

test("the public standalone WASM entry is unchanged from npm 3.0.0", async () => {
	const wasm = await readFile(
		new URL(import.meta.resolve("fast-bloom-filter/wasm/bloomfilter.wasm")),
	);
	assert.equal(
		createHash("sha256").update(wasm).digest("hex"),
		"ba0c4304ca15e6114d6140c868417314bc6754713d287107d6e22c88b6663cd3",
	);
});

test("the built ESM and CommonJS packages read each other's snapshots", async () => {
	const require = createRequire(import.meta.url);
	const CJSFilter = require("fast-bloom-filter");
	const source = await CJSFilter.create(2048, 7);
	source.addString("hello");
	const target = await ESMFilter.import(source.export());
	source.dispose();
	assert.equal(target.has(Buffer.from("hello")), true);
	target.dispose();
});

test("batches and prepared keys agree across module formats and hash implementations", async () => {
	const CJSFilter = createRequire(import.meta.url)("fast-bloom-filter");
	const a = await CJSFilter.create(8192, 10);
	const b = await ESMFilter.create(8192, 10);
	const bytes = Buffer.alloc(128 * 1024 + 3, 0x78).subarray(3);
	const key = a.prepare(bytes);
	assert.equal(key, b.prepare("x".repeat(bytes.length)));
	b.addPrepared(key);
	a.add(bytes);
	a.addMany(["12345678", "abcdefgh"]);
	b.addMany(Buffer.from("12345678abcdefgh"), 8);
	assert.deepEqual(b.export(), a.export());
	assert.deepEqual(b.hasMany(["12345678", "abcdefgh"]), Uint8Array.of(1, 1));
	assert.ok(a.hasPrepared(key));
	a.dispose();
	b.dispose();
});
