#include <node.h>
#include <algorithm>
#include <cstring>

#if NODE_MAJOR_VERSION < 24
#error "The optional native accelerator requires Node.js 24 or newer"
#endif

#define XXH_INLINE_ALL
#include "../src/wasm/xxhash.h"
#include "../src/wasm/probes.h"
#include "utf8.h"

namespace {
using Args = const v8::FunctionCallbackInfo<v8::Value>&;

// Only ASCII is already UTF-8. Leave one-byte Latin-1 conversion to Node.
bool is_ascii(const uint8_t* data, size_t length) {
  uint64_t bits = 0;
  size_t i = 0;
  for (; i + 8 <= length; i += 8) {
    uint64_t word;
    std::memcpy(&word, data + i, sizeof(word));
    bits |= word;
  }
  for (; i < length; ++i) bits |= data[i];
  return (bits & 0x8080808080808080ULL) == 0;
}

bool string_hash(Args args, uint64_t& hash) {
  // No V8 allocation or GC can occur while the view is alive.
  v8::String::ValueView view(args.GetIsolate(), args[0].As<v8::String>());
  if (view.is_one_byte()) {
    if (!is_ascii(view.data8(), view.length())) return false;
    hash = XXH3_64bits_withSeed(view.data8(), view.length(), seed);
  } else {
    hash = hash_utf16(view.data16(), view.length());
  }
  return true;
}

void prepare(Args args) {
  uint64_t hash;
  if (args[0]->IsString() && string_hash(args, hash))
    args.GetReturnValue().Set(v8::BigInt::NewFromUnsigned(args.GetIsolate(), hash));
}

// Borrow the exact WASM view for this call only. Never retain a pointer
// across a memory.grow or dispose. Undefined asks JS to use its fallback.
template <bool query>
void operate(Args args) {
  if (!args[1]->IsUint8Array() || !args[2]->IsUint32()) return;
  const uint32_t k = args[2].As<v8::Uint32>()->Value();
  if (k == 0 || k > 1024) return;

  uint64_t hash;
  // V8 can keep up to 64 bytes on its heap. GetContents copies those
  // inputs into the supplied storage and borrows larger buffers directly.
  uint8_t scratch[64];
  if (args[0]->IsUint8Array()) {
    auto input = args[0].As<v8::Uint8Array>()->GetContents({scratch, sizeof(scratch)});
    hash = XXH3_64bits_withSeed(input.data(), input.size(), seed);
  } else if (!args[0]->IsString() || !string_hash(args, hash)) {
    return;
  }

  auto set = args[1].As<v8::Uint8Array>()->GetContents({scratch, sizeof(scratch)});
  // An on-heap copy would silently lose writes. The WASM bitset always
  // has an external backing buffer, including for four-byte filters.
  if (set.data() == scratch || !set.size() || set.size() > UINT32_MAX / 8) return;
  const uint32_t bits = static_cast<uint32_t>(set.size() * 8);
  if constexpr (query) {
    args.GetReturnValue().Set(bloom_has_hash(hash, k, bits, set.data()) != 0);
  } else {
    bloom_add_hash(hash, k, bits, set.data());
    args.GetReturnValue().Set(true);
  }
}

void init(v8::Local<v8::Object> exports, v8::Local<v8::Value>,
          v8::Local<v8::Context>, void*) {
  NODE_SET_METHOD(exports, "hashString", prepare);
  NODE_SET_METHOD(exports, "add", operate<false>);
  NODE_SET_METHOD(exports, "has", operate<true>);
}
}  // namespace

NODE_MODULE_CONTEXT_AWARE(NODE_GYP_MODULE_NAME, init)
