// WASI Clang ships arm_neon.h without the SIMDe emulation used by Emscripten.
// Use native WASM SIMD for the long-input accumulation loop below.
#define XXH_HAS_INCLUDE(x) 0
#define XXH_ENABLE_AUTOVECTORIZE
#define XXH_INLINE_ALL
#include "./xxhash.h"
#include <wasm_simd128.h>

// XXH3 mixes each pair of adjacent 64-bit lanes with swapped input words
// and the unsigned product of the low and high halves of each keyed word.
static inline void accumulate_wasm(xxh_u64 *restrict acc, const xxh_u8 *restrict input,
                                   const xxh_u8 *restrict secret, size_t stripes) {
  for (size_t i = 0; i < stripes; ++i) {
    for (size_t j = 0; j < XXH_STRIPE_LEN; j += 32) {
      v128_t a = wasm_v128_load(input + j);
      v128_t b = wasm_v128_load(input + j + 16);
      v128_t x = wasm_v128_xor(a, wasm_v128_load(secret + j));
      v128_t y = wasm_v128_xor(b, wasm_v128_load(secret + j + 16));
      v128_t lo = wasm_i32x4_shuffle(x, y, 0, 2, 4, 6);
      v128_t hi = wasm_i32x4_shuffle(x, y, 1, 3, 5, 7);
      v128_t sum0 = wasm_i64x2_add(wasm_v128_load(acc + j / 8), wasm_i64x2_shuffle(a, a, 1, 0));
      v128_t sum1 = wasm_i64x2_add(wasm_v128_load(acc + j / 8 + 2), wasm_i64x2_shuffle(b, b, 1, 0));
      wasm_v128_store(acc + j / 8, wasm_i64x2_add(sum0, wasm_u64x2_extmul_low_u32x4(lo, hi)));
      wasm_v128_store(acc + j / 8 + 2, wasm_i64x2_add(sum1, wasm_u64x2_extmul_high_u32x4(lo, hi)));
    }
    input += XXH_STRIPE_LEN;
    secret += XXH_SECRET_CONSUME_RATE;
  }
}

#include "probes.h"

uint64_t bloom_hash(const uint8_t *data, uint32_t len) {
  if (len <= XXH3_MIDSIZE_MAX) return XXH3_64bits_withSeed(data, len, seed);
  return XXH3_hashLong_64b_withSeed_internal(data, len, seed, accumulate_wasm,
                                            XXH3_scrambleAcc, XXH3_initCustomSecret);
}

void bloom_add(const uint8_t *data, uint32_t len, uint32_t k, uint32_t bits,
               uint8_t *set) {
  bloom_add_hash(bloom_hash(data, len), k, bits, set);
}

uint32_t bloom_has(const uint8_t *data, uint32_t len, uint32_t k, uint32_t bits,
                   const uint8_t *set) {
  return bloom_has_hash(bloom_hash(data, len), k, bits, set);
}

void bloom_many(uint8_t *data, uint32_t width, uint32_t count,
                uint32_t k, uint32_t bits, uint8_t *set, int query) {
  // Width zero selects a little-endian uint32 length table before the keys.
  const uint8_t *key = width ? data : data + count * sizeof(uint32_t);
  for (uint32_t i = 0; i < count; ++i) {
    const uint32_t len = width ? width : ((const uint32_t *)data)[i];
    // Give Clang a constant length for packed 64-bit IDs.
    const uint64_t hash = width == 8 ? XXH3_64bits_withSeed(key, 8, seed)
                                     : bloom_hash(key, len);
    key += len;
    // A result byte only overwrites consumed input or length metadata.
    if (query) data[i] = bloom_has_hash(hash, k, bits, set);
    else bloom_add_hash(hash, k, bits, set);
  }
}

// WASM is little-endian. These two words reproduce exactly the bytes
// consumed by the ordinary XXH3 path, even when the high bits are set.
static inline uint64_t hash8(uint32_t lo, uint32_t hi) {
  const uint32_t data[] = {lo, hi};
  return XXH3_64bits_withSeed(data, 8, seed);
}

void bloom_add8(uint32_t lo, uint32_t hi, uint32_t k, uint32_t bits,
                uint8_t *set) {
  bloom_add_hash(hash8(lo, hi), k, bits, set);
}

uint32_t bloom_has8(uint32_t lo, uint32_t hi, uint32_t k, uint32_t bits,
                    const uint8_t *set) {
  return bloom_has_hash(hash8(lo, hi), k, bits, set);
}
