#pragma once
#include <stdint.h>

static const uint64_t seed = 0x1234567890ABCDEF;

// FBF2 derives k positions from the two halves of one seeded XXH3 hash.
// The high half of h * bits maps a 32-bit value to [0, bits).
static inline uint32_t index_for(uint32_t h, uint32_t bits) {
  return (uint32_t)(((uint64_t)h * bits) >> 32);
}

void bloom_add_hash(uint64_t hash, uint32_t k, uint32_t bits,
                    uint8_t *set) {
  uint32_t h = (uint32_t)(hash >> 32);
  const uint32_t step = (uint32_t)hash | 1u;
  for (uint32_t i = 0; i < k; ++i, h += step) {
    const uint32_t idx = index_for(h, bits);
    set[idx >> 3] |= 1u << (idx & 7);
  }
}

static inline uint32_t check_probes(uint32_t h, uint32_t step, uint32_t count,
                                    uint32_t bits, const uint8_t *set) {
  uint32_t found = 1;
  for (uint32_t i = 0; i < count; ++i, h += step) {
    const uint32_t idx = index_for(h, bits);
    found &= set[idx >> 3] >> (idx & 7);
  }
  return found;
}

uint32_t bloom_has_hash(uint64_t hash, uint32_t k, uint32_t bits,
                        const uint8_t *set) {
  uint32_t h = (uint32_t)(hash >> 32);
  const uint32_t step = (uint32_t)hash | 1u;
  // For small filters, grouping probes reduces unpredictable branches.
  // Above 128 KiB or with many probes, stop at the first missing bit
  // to avoid pulling unnecessary cache lines into memory.
  if (bits <= (1u << 20) && k <= 14) {
    if (k >= 4) {
      if (!check_probes(h, step, 4, bits, set)) return 0;
      h += 4 * step;
      k -= 4;
    }
    // Let Clang unroll the remaining probes for the common k=10 and k=7.
    if (k == 6) return check_probes(h, step, 6, bits, set);
    if (k == 3) return check_probes(h, step, 3, bits, set);
    return check_probes(h, step, k, bits, set);
  }
  for (uint32_t i = 0; i < k; ++i, h += step) {
    const uint32_t idx = index_for(h, bits);
    if (!(set[idx >> 3] & (1u << (idx & 7)))) return 0;
  }
  return 1;
}
