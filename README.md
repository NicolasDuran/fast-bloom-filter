# FAST-BLOOM-FILTER
[![License: ISC](https://img.shields.io/badge/License-ISC-green.svg)](LICENSE.md)



> A Bloom filter for Node.js powered by **WebAssembly**, written in **TypeScript and C**.

---

## 💡 What is a Bloom Filter?
A Bloom filter is a probabilistic set that guarantees no false negatives but tolerates unlikely false positives. 

With `n` items, `m` bits and `k` hash functions the false-positive probability is `P_fp ≈ (1 - e^{-kn/m})^k`; using the near-optimal `k ≈ (m/n) ln 2` yields `m ≈ -(n ln p)/(ln 2)^2` bits to hit a target rate `p` (≈9.6 bits per element for `p = 0.01`).



## 🚀 Install

```bash
npm install fast-bloom-filter
# or
pnpm add fast-bloom-filter
# or
bun add fast-bloom-filter
```

Requires Node.js 22 or newer.

The optional `xxhash-addon` dependency hashes byte keys of at least 4 KiB directly from your buffer. It also hashes strings of at least 32 KiB after UTF-8 encoding. The first such operation loads the addon synchronously. If it is unavailable or Node runs with `--no-addons`, the filter uses WASM for the same seeded XXH3 hash. Use `npm install --omit=optional fast-bloom-filter` for a WASM-only installation.

### Optional native acceleration

On Node.js 24 and newer, run `npm run build:native` in the package directory with Python and a C++ toolchain installed. This step never runs during installation. Rebuild after changing Node ABI or architecture. The first filter creation or import tries to load the module. If loading fails, the regular implementation remains available.

The local addon can hash and probe individual buffers longer than eight bytes and strings longer than 40 UTF-16 code units in a single native call. It reads ASCII directly, converts two-byte V8 strings to UTF-8 in bounded chunks and uses ARM64 SIMD for runs of equal-width characters. Node handles one-byte strings that contain non-ASCII characters. Short IDs still use the WASM fast path.

Both engines use the same bitset and FBF2 probe code. You can mix native, WASM, batched and prepared operations on one filter. Run `node --test tests/check-native.mjs` after building both the package and the addon to check interoperability.

## 🛠️ Usage

```TypeScript
import FastBloomFilter from "fast-bloom-filter";

// Create a bloom filter for 100 elements with an expected false positive rate of 0.01
const bloomFilter = await FastBloomFilter.createOptimal(100, 0.01);
// Create a bloom filter of 100 bits with 4 hash rounds
//const bloomFilter = await FastBloomFilter.create(100, 4);

bloomFilter.addString("hello");
bloomFilter.add(Buffer.from([0x01, 0x02, 0x03]));

bloomFilter.hasString("hello"); // true
bloomFilter.has(Buffer.from([0x01, 0x02, 0x03])); // true
bloomFilter.hasString("foo"); // likely false
bloomFilter.has(Buffer.from([0x01, 0x02, 0x03, 0x04])); // likely false

const snapshot = bloomFilter.export();
bloomFilter.dispose();

const restored = await FastBloomFilter.import(snapshot);
restored.hasString("hello"); // true
restored.has(Buffer.from([0x01, 0x02, 0x03])); // true
restored.hasString("foo"); // likely false
restored.has(Buffer.from([0x01, 0x02, 0x03, 0x04])); // likely false
restored.dispose();
```

The string methods use UTF-8. The byte methods accept `Uint8Array` and Node.js `Buffer` views. Filters round the requested bit count up to a multiple of 32 and accept 1 to 1,024 hash rounds. The maximum bit count is 4,294,967,264.

Each filter starts with one 64 KiB WASM page and grows to fit its bitset and temporary input space. Call `dispose()` when finished. The module can reuse one cleared single-page instance. Larger instances are released for garbage collection. Further operations on a disposed filter throw.

Snapshots use the FBF2 format. The 12-byte header contains the ASCII magic, followed by the bit count and hash count as little-endian unsigned 32-bit integers. The payload is exactly `bitCount / 8` bytes. You can reuse the source buffer as soon as you call `import()`.

### Reject missing large keys early

For workloads with frequent misses on large strings or buffers, pass `{ largeKeyPrefilter: true }` to `create` or `createOptimal`.

```ts
const filter = await FastBloomFilter.createOptimal(8192, 0.001, {
  largeKeyPrefilter: true,
});
filter.add(Buffer.alloc(131072, 65));
filter.hasString("A".repeat(131072)); // true
filter.has(Buffer.alloc(131072, 66)); // likely false
filter.dispose();
```

For keys of at least 4 KiB, a second bitset records two positions derived from the first and last eight bytes. A missing bit proves absence. Every insertion and possible match still hashes the entire key, including any bytes changed in the middle. The extra bitset uses half the main bitset size, rounded up to a word and bounded to 1–64 KiB. It helps most when the ends vary and the extra bitset has many unset bits. Shared headers and footers, or a full prefilter, can leave only the extra checking cost.

The prefilter is off by default. It can eliminate some false positives. It stays out of FBF2 snapshots, so imported filters and `hasPrepared` use the main bitset alone and can return additional false positives. Calling `addPrepared` or inserting a large shared-memory view disables the prefilter for that instance because the original bytes are unavailable or could change during hashing.

### Insert and query batches

Use `addMany` and `hasMany` with an array of strings or packed fixed-width byte records. The width is in bytes and must divide the input length exactly. Each lookup returns an independent `Uint8Array` in input order. A zero means absent and a one means possibly present.

```ts
const filter = await FastBloomFilter.createOptimal(10_000, 0.01);
filter.addMany(["alice", "bob"]);
const matches = filter.hasMany(["bob", "carol"]);

// Two consecutive 8-byte IDs, already packed in one buffer
const ids = Buffer.from("0123456789abcdef0011223344556677", "hex");
filter.addMany(ids, 8);
filter.hasMany(ids, 8); // Uint8Array [1, 1]
filter.has(ids.subarray(0, 8)); // true
filter.dispose();
```

Batching saves per-key calls and avoids creating a separate view for every packed ID. Non-ASCII strings are encoded independently to preserve their UTF-8 boundaries.

### Reuse a key across filters

If the same large key is used repeatedly, `prepare` computes its digest once. The result is a `PreparedKey` bigint that works with any FBF2 filter, including filters with different sizes and hash counts. It captures the bytes at preparation time. Prepare it again after changing the input.

```ts
const first = await FastBloomFilter.create(8192, 4);
const second = await FastBloomFilter.create(32768, 7);
const bytes = Buffer.alloc(128 * 1024, 42);
const key = first.prepare(bytes);
first.addPrepared(key);
second.addPrepared(key);
first.dispose();
second.hasPrepared(key); // true
second.has(bytes); // true
second.dispose();
```

## 📐 Theory

📄 Burton H. Bloom (1970)<br>
[_Space/time trade-offs in hash coding with allowable errors_](https://dl.acm.org/doi/10.1145/362686.362692)

📄 Kirsch and Mitzenmacher (2006)<br>
[_Less Hashing, Same Performance: Building a Better Bloom Filter_](https://www.eecs.harvard.edu/~michaelm/postscripts/rsa2008.pdf)


## 📊 Benchmarks

[Complete benchmark results](https://github.com/NicolasDuran/fast-bloom-filter/blob/main/benchmark/report.md)

Medians of 5 runs on Node.js 24.16 and an Apple M5 Pro, using a regular install without the locally built C++ addon. Each run inserts into a fresh filter. Compare the libraries with each other rather than reading the throughput as absolute, because it varies with machine load.

### 100,000 strings, 2,097,152 bits (256 KiB), 10 hashes

| Adapter | Add Throughput | Has-hit Throughput | Has-miss Throughput | FP Rate |
|:--|--:|--:|--:|--:|
| FastBloomFilter | **19.26 Mops** <br><sub>100.0% of best</sub> | **20.75 Mops** <br><sub>100.0% of best</sub> | **19.99 Mops** <br><sub>100.0% of best</sub> | 0.00500% <br><sub>80.0% of best</sub> |
| bloomfilter | 11.05 Mops <br><sub>57.4% of best</sub> | 11.36 Mops <br><sub>54.7% of best</sub> | 10.77 Mops <br><sub>53.9% of best</sub> | 0.00600% <br><sub>66.7% of best</sub> |
| @ably/bloomit | 1.598 Mops <br><sub>8.3% of best</sub> | 1.638 Mops <br><sub>7.9% of best</sub> | 2.529 Mops <br><sub>12.7% of best</sub> | 0.00700% <br><sub>57.1% of best</sub> |
| bloom-filter | 1.431 Mops <br><sub>7.4% of best</sub> | 1.353 Mops <br><sub>6.5% of best</sub> | 5.252 Mops <br><sub>26.3% of best</sub> | 0.0120% <br><sub>33.3% of best</sub> |
| bloom-filters | 166.6 Kops <br><sub>0.9% of best</sub> | 172.6 Kops <br><sub>0.8% of best</sub> | 162.3 Kops <br><sub>0.8% of best</sub> | **0.00400%** <br><sub>100.0% of best</sub> |

To measure one key per call, build and run `pnpm bench:smoke --individual`. Run `pnpm bench:smoke` to include batches and prepared keys. See the [benchmark instructions](benchmark/README.md) for the workload and how to compare two builds.

## 🧪 Development

The checked-in WASM modules let a fresh clone run the TypeScript tests and build the distributable package without installing a C compiler.

```bash
pnpm install
pnpm test
pnpm build
```

For C changes, put Zig 0.14.1 on your PATH. Its bundled Clang and WASI libraries build the core module with one compile job. Rebuild and include both `src/wasm/core.wasm` and `src/wasm/ascii.wasm` with the source changes. Changes to `src/wasm/probes.h` also require rebuilding the optional native addon if installed. The small ASCII encoder shares the filter’s memory. Runtimes without JS string builtins use Node’s UTF-8 writer.

The exported `fast-bloom-filter/wasm/bloomfilter.wasm` file retains the standalone Emscripten binary shipped in 3.0.0. Its source and binary are kept for compatibility with direct WASM consumers. The Node.js wrapper uses `core.wasm` and `ascii.wasm`. If you bundle the library, copy both files from `dist/wasm/` into a `wasm/` directory next to your bundle.

```bash
pnpm build:full
pnpm test
node --test tests/package.test.mjs
```
