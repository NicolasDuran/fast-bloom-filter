#pragma once
#ifdef __aarch64__
#include <arm_neon.h>
#endif

namespace {
inline uint8_t continuation(uint32_t c) { return 0x80 | (c & 63); }

#ifdef __aarch64__
inline uint8x16_t continuation16(uint8x16_t c) {
  return vorrq_u8(vdupq_n_u8(0x80), vandq_u8(c, vdupq_n_u8(63)));
}

// Interleaving stores write 16 code units in UTF-8 order. Only consume
// uniform runs. Mixed widths and unpaired surrogates use the scalar loop.
inline size_t encode16(const uint16_t* p, uint8_t* out) {
  const auto x = vld1q_u16(p), y = vld1q_u16(p + 8);
  const auto low = vminvq_u16(vminq_u16(x, y));
  const auto high = vmaxvq_u16(vmaxq_u16(x, y));
  const auto last = vcombine_u8(vmovn_u16(x), vmovn_u16(y));
  if (high < 0x80) {
    vst1q_u8(out, last);
    return 16;
  }
  const auto mid = vcombine_u8(vshrn_n_u16(x, 6), vshrn_n_u16(y, 6));
  if (low >= 0x80 && high < 0x800) {
    const uint8x16x2_t pairs = {vorrq_u8(mid, vdupq_n_u8(0xc0)), continuation16(last)};
    vst2q_u8(out, pairs);
    return 32;
  }
  if (low >= 0x800 && (high < 0xd800 || low >= 0xe000)) {
    const auto top = vcombine_u8(vmovn_u16(vshrq_n_u16(x, 12)), vmovn_u16(vshrq_n_u16(y, 12)));
    const uint8x16x3_t triples = {vorrq_u8(top, vdupq_n_u8(0xe0)),
                                continuation16(mid), continuation16(last)};
    vst3q_u8(out, triples);
    return 48;
  }
  if (low >= 0xd800 && high < 0xe000) {
    const auto pair = vld2q_u16(p);
    if (vmaxvq_u16(pair.val[0]) >= 0xdc00 || vminvq_u16(pair.val[1]) < 0xdc00) return 0;
    // Each code point is (a << 10) | b, including the 0x10000 offset.
    const auto a = vsubq_u16(pair.val[0], vdupq_n_u16(0xd800 - 64));
    const auto b = vandq_u16(pair.val[1], vdupq_n_u16(1023));
    const auto tail = [](uint8x8_t c) {
      return vorr_u8(vdup_n_u8(0x80), vand_u8(c, vdup_n_u8(63)));
    };
    const uint8x8x4_t quads = {
        vorr_u8(vshrn_n_u16(a, 8), vdup_n_u8(0xf0)), tail(vshrn_n_u16(a, 2)),
        tail(vmovn_u16(vorrq_u16(vshlq_n_u16(a, 4), vshrq_n_u16(b, 6)))),
        tail(vmovn_u16(b))};
    vst4_u8(out, quads);
    return 32;
  }
  return 0;
}
#endif

// Hash bounded chunks without allocating a second copy of the whole key.
// A surrogate pair may consume one extra code unit at a chunk boundary.
uint64_t hash_utf16(const uint16_t* src, size_t length) {
  constexpr size_t chunk = 4096;
  uint8_t bytes[3 * chunk + 4];
  XXH3_state_t state;
  XXH3_INITSTATE(&state);
  XXH3_64bits_reset_withSeed(&state, seed);
  size_t i = 0;
  while (i < length) {
    const size_t end = std::min(length, i + chunk);
    size_t n = 0;
    while (i < end) {
#ifdef __aarch64__
      if (end - i >= 16) {
        const size_t written = encode16(src + i, bytes + n);
        if (written) {
          i += 16;
          n += written;
          continue;
        }
      }
#endif
      const size_t stop = std::min(end, i + 8);
      while (i < stop) {
        uint32_t c = src[i++];
        if (c < 0x80) {
          bytes[n++] = c;
          continue;
        }
        if (c >= 0xd800 && c < 0xe000) {
          if (c < 0xdc00 && i < length && (src[i] & 0xfc00) == 0xdc00)
            c = 0x10000 + ((c - 0xd800) << 10) + (src[i++] & 1023);
          else
            c = 0xfffd;
        }
        if (c < 0x800) {
          bytes[n++] = 0xc0 | (c >> 6);
        } else {
          if (c < 0x10000) {
            bytes[n++] = 0xe0 | (c >> 12);
          } else {
            bytes[n++] = 0xf0 | (c >> 18);
            bytes[n++] = continuation(c >> 12);
          }
          bytes[n++] = continuation(c >> 6);
        }
        bytes[n++] = continuation(c);
      }
    }
    XXH3_64bits_update(&state, bytes, n);
  }
  return XXH3_64bits_digest(&state);
}
}  // namespace
