# Changelog

## 3.1.0 - 2027-01-02

### Compatibility

- The existing Node.js 22+ API, FBF2 snapshot format and standalone `wasm/bloomfilter.wasm` entry remain available.
- Byte keys and imported snapshots must be `Uint8Array` or Node.js `Buffer` views. Other array-like objects that previously underwent implicit conversion now throw. Import also rejects a bit count that is not a multiple of 32. Snapshots exported by 3.0.0 already meet this requirement.
- Applications that bundle the library and copy its WASM files must now copy `core.wasm` and `ascii.wasm` from `dist/wasm/`. Copying only `bloomfilter.wasm` is no longer enough.
- `createOptimal` can allocate more bits when the requested false-positive rate calls for a single hash. Use `create(bitCount, hashCount)` for a fixed layout.
- Rebuilding the internal WASM modules from C now uses Zig 0.14.1. Normal builds use the checked-in modules.

### Improvements

- Speed up individual string and byte operations, add batch and prepared-key methods, and support optional early rejection of absent large keys.
- Add optional native acceleration with a WASM fallback. Keep the bitset shared across both execution paths.
- Support filters larger than the previous fixed WASM heap and capture snapshot data before asynchronous import can yield.
- Correct the CommonJS declarations and benchmark comparisons.

## 3.0.0 - 2026-05-17

### Breaking changes

- Raise the minimum supported Node.js version from 20 to 22.
- Reject operations after `dispose()` instead of continuing on freed WASM memory.
- Reject invalid constructor inputs and malformed serialized filters, and cap `hashCount` at 1,024.

### Improvements

- Cache the compiled WASM module and load its bytes asynchronously before instantiating filters.
- Keep runtime constants private to the module instead of exposing them on the public class export.
- Make clean checkouts and standard package builds self-contained with a checked-in WASM artifact and CI coverage.
- Refresh benchmark methodology, package metadata, and dependency hygiene.
- Expand deterministic test coverage across raw bytes, UTF-8 inputs, empty strings, and serialized edge cases.
