# Local checks

From the repository root, run `pnpm build` and `pnpm bench:smoke`. To measure an older build with the same script, pass its absolute path to `pnpm bench:smoke /path/to/old/dist/index.js`. Keep the matching WASM files next to each build in `dist/wasm/`.

To time only the public single-key methods, use `pnpm bench:smoke --individual` and `pnpm bench:smoke --individual /path/to/old/dist/index.js`. This mode also measures 28-byte buffers and 128 KiB ASCII strings. It never uses batches or prepared keys. Each hit or miss calls the scalar lookup once and writes one result byte. All strings and buffers are generated before timing.

To isolate the large-key optimizations on Node 24, run the following in a fresh checkout after building the package.

```sh
pnpm bench:smoke --individual
npm run build:native
pnpm bench:smoke --individual
pnpm bench:smoke --individual --prefilter
```

The second run enables native hashing and probes for eligible strings and buffers. The third also requests an auxiliary bitset for early rejection. It adds 8 KiB for a 16 KiB main bitset. Regular large-key misses use a different repeated byte throughout the key. In the “same edges” rows the absent keys differ from inserted keys by just one interior byte, forcing a full hash. Compare both cases. With only 16 large keys or two 2 MiB keys, very short miss timings are sensitive to timer resolution and scheduling. Use these as directional checks.

Run `pnpm bench:smoke --unicode` to compare individual ASCII, Latin-1, CJK, mixed-language and emoji calls. Each sample has six distinct keys of roughly 131,072 UTF-16 code units. UTF-8 byte lengths differ. The inputs use repeated patterns to isolate conversion costs. Compare builds within each row. Omit `--prefilter` to include full hashing on misses.

The smoke check reports median nanoseconds per key over nine samples after twelve warmups. Each sample inserts distinct keys into a fresh filter and then checks known hits and absent keys against that populated filter. It times only insertions and lookups, including result masks, input copies and any scratch space growth. It excludes creation, disposal, dataset generation, validation and initial module loading. It fails on a missed insertion or a false-positive rate of 1% or higher for these fixed inputs.

The default bitset is 16 KiB with ten probes. Both builds use the same inputs and filter settings for each row.

- Individual calls use 8,192 strings or byte buffers, sixteen 128 KiB buffers or two 2 MiB buffers. The sparse case uses a 2 MiB bitset.
- The string batch uses 8,192 paths. The packed cases start with one buffer holding 8,192 consecutive 8-byte records, with separate rows for ten and four probes. Older builds use an equivalent loop with a byte view per record. The individual-buffer row starts with views already available.
- The reuse case feeds the same sixteen 128 KiB keys through eight sequential filters. It charges one preparation per key for each column independently. Older builds hash each key on every operation. This workload only applies if the same bytes are reused.

Run comparisons in separate processes with the same Node version. Native hashing, when installed, loads during warmup. To check the WASM fallback, run `node --no-addons --expose-gc benchmark/smoke.mjs` from the repository root. The package script limits V8 old space to 96 MiB and WASM memory to 300 pages per instance. It requests collection periodically between sparse samples. Buffers, code and WASM live outside old space, so the script also reports peak process RSS.

After running `npm ci` in this directory, `npm test` exercises the comparison logic with tiny datasets.

## Full comparison

The full suite is resource intensive. It generates up to two million strings, runs external libraries and rewrites `benchmark/report.md`. Only run it when you have spare memory and CPU. In this directory, install with `npm ci` and run `npm run bench`. Set `BENCH_RUNS` to a positive integer to change the default of three repetitions.

Each run starts with an empty filter, then measures lookups against that same populated filter. The harness excludes any result with a missed insertion. The `bloom-filter` adapter includes UTF-8 conversion for string inputs.

Libraries in the comparison

bloomfilter https://www.npmjs.com/package/bloomfilter

bloom-filters https://www.npmjs.com/package/bloom-filters

bloom-filter https://www.npmjs.com/package/bloom-filter

@ably/bloomit https://www.npmjs.com/package/@ably/bloomit

Only libraries that can be configured with the same explicit bit count and hash count are included in the comparative report. Buffer scenarios include only adapters with native Buffer support.
