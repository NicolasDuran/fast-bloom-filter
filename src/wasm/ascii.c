#include <stdint.h>

// This small module shares the filter's input space. Keeping the JS string
// builtin here leaves core.wasm usable without imports.
__attribute__((import_module("wasm:js-string"), import_name("charCodeAt")))
extern uint32_t char_code(__externref_t text, uint32_t index);

// The caller bounds len by both the string length and the available space.
// Check all 16 bits before accepting the low bytes as UTF-8.
__attribute__((export_name("write_ascii")))
int write_ascii(__externref_t text, uint32_t len, uint8_t *input) {
  uint32_t high = 0;
  #pragma clang loop unroll_count(4)
  for (uint32_t i = 0; i < len; ++i) {
    const uint32_t c = char_code(text, i);
    input[i] = c;
    high |= c;
  }
  return high <= 127;
}
