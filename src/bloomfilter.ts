import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isSharedArrayBuffer, isUint8Array } from "node:util/types";

const MAGIC = new Uint8Array([0x46, 0x42, 0x46, 0x32]); // "FBF2"
const HEADER_LENGTH = MAGIC.length + 8;
const PAGE_BYTES = 64 * 1024;
const STRING_BATCH_SIZE = 1024;
const PACKED_BATCH_BYTES = 16 * 1024;
const WORD_BITS = 32;
const MAX_UINT32 = 0xffff_ffff;
const MAX_HASH_COUNT = 1_024;
const MAX_BIT_COUNT = MAX_UINT32 - (MAX_UINT32 % WORD_BITS);

const EMPTY = Buffer.alloc(0);

// Native hashing avoids copying large byte keys into WASM. Small inputs
// are faster with a single JS-to-WASM call, even including the copy.
const NATIVE_THRESHOLD = 4096;
// Encoded text is already in WASM. A native call only pays off for
// larger keys here, because it requires a view of the written prefix.
const NATIVE_STRING_THRESHOLD = 32 * 1024;
const ASCII_LIMIT = 40;
const PREFILTER_MIN_BYTES = 4096;
type NativeHash = { hashInt(data: Uint8Array): bigint };
let native: NativeHash | null | undefined;
type NativeOp = (
	key: string | Uint8Array,
	bits: Uint8Array,
	k: number,
) => boolean | undefined;
type Accelerator = {
	add: NativeOp;
	has: NativeOp;
	hashString(text: string): bigint | undefined;
};

function loadAccelerator(): Accelerator | undefined {
	if (Number.parseInt(process.versions.node, 10) < 24) return;
	try {
		return createRequire(import.meta.url)(
			"../native/build/Release/filter.node",
		);
	} catch {
		// The optional V8 module is built locally for a particular Node ABI.
		return;
	}
}

function nativeHash(): NativeHash | null {
	if (native !== undefined) return native;
	try {
		const { XXHash3 } = createRequire(import.meta.url)("xxhash-addon");
		native = XXHash3.withSeed(0x1234567890abcdefn) as NativeHash;
	} catch {
		// Optional dependency omitted or the platform disallows native addons.
		native = null;
	}
	return native;
}

// For 8-byte IDs we can pass two little-endian words directly to WASM.
function byteWord(key: Uint8Array, i: number): number {
	return key[i] | (key[i + 1] << 8) | (key[i + 2] << 16) | (key[i + 3] << 24);
}

function asciiWord(text: string, i: number): number {
	const a = text.charCodeAt(i);
	const b = text.charCodeAt(i + 1);
	const c = text.charCodeAt(i + 2);
	const d = text.charCodeAt(i + 3);
	// A packed ASCII word cannot have its sign bit set.
	return (a | b | c | d) > 0x7f ? -1 : a | (b << 8) | (c << 16) | (d << 24);
}

// Two probes over the sampled edges. The sample can only rule a key out. Even a
// perfect match here still goes through the full seeded XXH3 hash.
function checkEdges(
	table: Uint32Array,
	query: boolean,
	a: number,
	b: number,
	c: number,
	d: number,
): boolean {
	let h = Math.imul(a, 0x9e3779b1) + b;
	h = Math.imul(h ^ (h >>> 16), 0x85ebca77) + c;
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae3d) + d;
	const x = Math.imul(h ^ (h >>> 16), 0x9e3779b1);
	const y = Math.imul(x ^ (x >>> 16), 0x85ebca77);
	const i = (x >>> 5) % table.length;
	const j = (y >>> 5) % table.length;
	const first = 1 << (x & 31);
	const second = 1 << (y & 31);
	if (query) return !!(table[i] & first) && !!(table[j] & second);
	table[i] |= first;
	table[j] |= second;
	return true;
}

function checkByteEdges(
	table: Uint32Array,
	query: boolean,
	data: Uint8Array,
	length: number,
) {
	return checkEdges(
		table,
		query,
		byteWord(data, 0),
		byteWord(data, 4),
		byteWord(data, length - 8),
		byteWord(data, length - 4),
	);
}

function checkTextEdges(
	table: Uint32Array,
	query: boolean,
	text: string,
): boolean {
	const a = asciiWord(text, 0);
	const b = asciiWord(text, 4);
	const c = asciiWord(text, text.length - 8);
	const d = asciiWord(text, text.length - 4);
	if ((a | b | c | d) >= 0) return checkEdges(table, query, a, b, c, d);
	// Include one extra code unit so a surrogate pair spanning the
	// cut cannot change any of the eight bytes used from either end.
	const start = Buffer.from(text.slice(0, 9));
	const end = Buffer.from(text.slice(-9));
	return checkEdges(
		table,
		query,
		byteWord(start, 0),
		byteWord(start, 4),
		byteWord(end, end.length - 8),
		byteWord(end, end.length - 4),
	);
}

function checkBytes(key: Uint8Array) {
	if (!isUint8Array(key)) throw new TypeError("Expected a Uint8Array");
}

function checkPrepared(key: PreparedKey) {
	if (typeof key !== "bigint" || BigInt.asUintN(64, key) !== key) {
		throw new TypeError("Expected an unsigned 64-bit prepared key");
	}
}

type Modules = {
	core: WebAssembly.Module;
	ascii?: WebAssembly.Module;
	accelerator?: Accelerator;
};
let spareInstance: WasmExports | undefined;
let modules: Modules | undefined;
let modulesPromise: Promise<Modules> | undefined;

async function compileModules(): Promise<Modules> {
	const [coreBytes, asciiBytes] = await Promise.all([
		readFile(new URL("./wasm/core.wasm", import.meta.url)),
		readFile(new URL("./wasm/ascii.wasm", import.meta.url)),
	]);
	const core = await WebAssembly.compile(new Uint8Array(coreBytes));
	const ascii = await WebAssembly.compile(new Uint8Array(asciiBytes), {
		builtins: ["js-string"],
	});
	// Older runtimes can ignore the compile option. In that case the
	// builtin remains an unresolved import and Buffer.write handles UTF-8.
	const needsBuiltin = WebAssembly.Module.imports(ascii).some(
		(item) => item.module === "wasm:js-string",
	);
	return {
		core,
		ascii: needsBuiltin ? undefined : ascii,
		accelerator: loadAccelerator(),
	};
}

function loadModules(): Promise<Modules> {
	modulesPromise ??= compileModules()
		.then((compiled) => {
			modules = compiled;
			return compiled;
		})
		.catch((error) => {
			modulesPromise = undefined;
			throw error;
		});
	return modulesPromise;
}

function instantiate({ core, ascii }: Modules): WasmExports {
	const ex = new WebAssembly.Instance(core).exports as unknown as WasmExports;
	ex._initialize();
	if (!ascii) return ex;
	const encoder = new WebAssembly.Instance(ascii, {
		env: { memory: ex.memory },
	});
	return { ...ex, write_ascii: encoder.exports.write_ascii as WriteAscii };
}

function growMemory(memory: WebAssembly.Memory, end: number) {
	const extra = end - memory.buffer.byteLength;
	if (extra > 0) {
		if (end > 2 ** 32) throw new RangeError("WASM address space exceeded");
		memory.grow(Math.ceil(extra / PAGE_BYTES));
	}
}

export type BloomFilterExport = Uint8Array;
export interface BloomFilterOptions {
	/** Spend 1–64 KiB on early rejection of keys of at least 4 KiB. */
	largeKeyPrefilter?: boolean;
}
declare const prepared: unique symbol;
/** A seeded XXH3 digest for use with any FBF2 filter. */
export type PreparedKey = bigint & { readonly [prepared]: true };

/**
 * An isolated WASM instance holds a word-aligned bitset followed by reusable
 * input space. Strings and their UTF-8 bytes have identical membership.
 */
export default class FastBloomFilter {
	readonly #bitCount: number;
	readonly #byteCount: number;
	readonly #hashCount: number;

	readonly #bitsetPtr: number;
	readonly #bufferPtr: number;
	readonly #accelerator?: Accelerator;
	#ex: WasmExports | undefined;
	#input: Buffer;
	#bits: Uint8Array;
	#empty: boolean;
	#prefilter?: Uint32Array;

	public get bitCount(): number {
		return this.#bitCount;
	}
	public get hashCount(): number {
		return this.#hashCount;
	}

	private constructor(
		bitCount: number,
		hashCount: number,
		module: Modules,
		data?: Uint8Array,
	) {
		let ex = spareInstance;
		if (ex) {
			spareInstance = undefined;
		} else {
			ex = instantiate(module);
		}
		this.#bitCount = FastBloomFilter.roundBitCount(bitCount);
		this.#byteCount = this.#bitCount / 8;
		this.#hashCount = hashCount;
		// This instance never calls malloc. The linker reserves everything
		// below __heap_base for static data and the stack.
		this.#bitsetPtr = ex.__heap_base.value;
		this.#bufferPtr = this.#bitsetPtr + this.#byteCount;
		growMemory(ex.memory, this.#bufferPtr);
		this.#accelerator = module.accelerator;
		this.#bits = new Uint8Array(
			ex.memory.buffer,
			this.#bitsetPtr,
			this.#byteCount,
		);
		if (data) this.#bits.set(data);
		this.#empty = !data;
		this.#ex = ex;
		this.#input = Buffer.from(ex.memory.buffer, this.#bufferPtr);
	}

	/**
	 * Load the WASM module and return a ready-to-use Bloom filter.
	 *
	 * @param bitCount Desired number of bits. Rounded up to the nearest multiple of 32.
	 * @param hashCount Number of hash rounds (k). Use an integer from 1 to 1,024.
	 * @param options Enable the optional in-memory prefilter for large keys.
	 * @returns A promise that resolves to the created bloom filter.
	 */
	static async create(
		bitCount: number,
		hashCount: number,
		options?: BloomFilterOptions,
	): Promise<FastBloomFilter> {
		FastBloomFilter.assertValidParameters(bitCount, hashCount);

		const module = modules ?? (await loadModules());
		const filter = new FastBloomFilter(bitCount, hashCount, module);
		if (options?.largeKeyPrefilter) {
			// Aim for half the main bitset, bounded to 1–64 KiB per filter.
			const words = Math.ceil(filter.#byteCount / 8);
			filter.#prefilter = new Uint32Array(
				Math.max(256, Math.min(16384, words)),
			);
		}
		return filter;
	}

	/**
	 * Create a bloom filter with the optimal parameters for the given expected items and false positive rate.
	 * @param expectedItems Expected number of items to be inserted into the bloom filter.
	 * @param falsePositiveRate Desired false positive rate.
	 * @param options Enable the optional in-memory prefilter for large keys.
	 * @returns A promise that resolves to the created bloom filter.
	 */
	static async createOptimal(
		expectedItems: number,
		falsePositiveRate: number,
		options?: BloomFilterOptions,
	): Promise<FastBloomFilter> {
		if (!Number.isSafeInteger(expectedItems)) {
			throw new Error("expectedItems must be a positive safe integer");
		}
		if (expectedItems <= 0) {
			throw new Error("expectedItems must be > 0");
		}
		if (
			!Number.isFinite(falsePositiveRate) ||
			falsePositiveRate <= 0 ||
			falsePositiveRate >= 1
		) {
			throw new Error("falsePositiveRate must be between 0 and 1");
		}

		const ln2 = Math.log(2);
		const bitCount = Math.ceil(
			(-expectedItems * Math.log(falsePositiveRate)) / (ln2 * ln2),
		);
		const hashCount = Math.max(1, Math.round((bitCount / expectedItems) * ln2));

		// When the continuous optimum drops below one hash, rounding k
		// up without resizing can make the filter almost certain to match.
		if (hashCount === 1) {
			return FastBloomFilter.create(
				Math.ceil(-expectedItems / Math.log1p(-falsePositiveRate)),
				1,
				options,
			);
		}
		return FastBloomFilter.create(bitCount, hashCount, options);
	}

	private static roundBitCount(bitCount: number): number {
		return Math.ceil(bitCount / WORD_BITS) * WORD_BITS;
	}

	private static assertValidParameters(
		bitCount: number,
		hashCount: number,
	): void {
		if (!Number.isSafeInteger(bitCount)) {
			throw new Error("bitCount must be a positive safe integer");
		}
		if (bitCount <= 0) {
			throw new Error("bitCount must be > 0");
		}
		if (bitCount > MAX_BIT_COUNT) {
			throw new Error(`bitCount must be <= ${MAX_BIT_COUNT}`);
		}
		if (!Number.isSafeInteger(hashCount)) {
			throw new Error("hashCount must be a positive safe integer");
		}
		if (hashCount <= 0) {
			throw new Error("hashCount must be > 0");
		}
		if (hashCount > MAX_HASH_COUNT) {
			throw new Error(`hashCount must be <= ${MAX_HASH_COUNT}`);
		}
	}

	#exports(): WasmExports {
		if (!this.#ex) throw new Error("Bloom filter has been disposed");
		return this.#ex;
	}

	#growInput(length: number) {
		const { memory } = this.#exports();
		try {
			growMemory(memory, this.#bufferPtr + length);
		} catch (cause) {
			throw new RangeError("Unable to allocate WASM input buffer", { cause });
		}
		// Memory growth detaches all previous views.
		this.#bits = new Uint8Array(
			memory.buffer,
			this.#bitsetPtr,
			this.#byteCount,
		);
		this.#input = Buffer.from(memory.buffer, this.#bufferPtr);
	}

	#writeString(text: string): number {
		// UTF-8 needs at least one byte per code unit. Start with this lower
		// bound so a new, larger ASCII key only requires one pass.
		if (text.length > this.#input.length) this.#growInput(text.length);
		const written = this.#input.write(text);
		// Buffer.write stops before a partial UTF-8 character. If at least
		// four bytes remain, even the longest code point would have fit.
		if (
			written + 4 > this.#input.length &&
			text.length * 3 > this.#input.length
		) {
			const bytes = Buffer.byteLength(text);
			if (bytes > this.#input.length) {
				this.#growInput(bytes);
				return this.#input.write(text);
			}
		}
		return written;
	}

	#encodedKey(length: number): number | bigint {
		if (length >= NATIVE_STRING_THRESHOLD) {
			const hasher = nativeHash();
			if (hasher) return hasher.hashInt(this.#input.subarray(0, length));
		}
		return length;
	}

	#byteKey(buffer: Uint8Array): number | bigint {
		const length = buffer.length;
		if (length >= NATIVE_THRESHOLD) {
			const hasher = nativeHash();
			if (hasher) return hasher.hashInt(buffer);
		}
		if (length > this.#input.length) this.#growInput(length);
		// A short loop costs less than TypedArray.set for tiny IDs.
		if (length <= 8) {
			for (let i = 0; i < length; i++) this.#input[i] = buffer[i];
		} else {
			this.#input.set(buffer);
		}
		return length;
	}

	#words(ex: WasmExports, lo: number, hi: number, query: boolean): boolean {
		if (query)
			return (
				ex.bloom_has8(
					lo,
					hi,
					this.#hashCount,
					this.#bitCount,
					this.#bitsetPtr,
				) === 1
			);
		ex.bloom_add8(lo, hi, this.#hashCount, this.#bitCount, this.#bitsetPtr);
		this.#empty = false;
		return true;
	}

	// A number is the encoded length in WASM, a bigint is a native digest.
	#inputOp(ex: WasmExports, key: number | bigint, query: boolean): boolean {
		if (typeof key === "bigint") return this.#hashOp(ex, key, query);
		if (query)
			return (
				ex.bloom_has(
					this.#bufferPtr,
					key,
					this.#hashCount,
					this.#bitCount,
					this.#bitsetPtr,
				) === 1
			);
		ex.bloom_add(
			this.#bufferPtr,
			key,
			this.#hashCount,
			this.#bitCount,
			this.#bitsetPtr,
		);
		this.#empty = false;
		return true;
	}

	#stringOp(text: string, query: boolean): boolean {
		const ex = this.#exports();
		if (typeof text !== "string") throw new TypeError("Expected a string");
		if (query && this.#empty) return false;
		if (text.length === 8) {
			const lo = asciiWord(text, 0);
			const hi = asciiWord(text, 4);
			if ((lo | hi) >= 0) return this.#words(ex, lo, hi, query);
		} else if (
			text.length <= ASCII_LIMIT &&
			text.length <= this.#input.length &&
			ex.write_ascii?.(text, text.length, this.#bufferPtr)
		) {
			return this.#inputOp(ex, text.length, query);
		}
		return this.#utf8Op(ex, text, query);
	}

	#utf8Op(ex: WasmExports, text: string, query: boolean): boolean {
		const table = this.#prefilter;
		// UTF-8 has at least one byte per code unit. Shorter strings
		// may also qualify, but only after determining their byte length.
		const sampled = table && text.length >= PREFILTER_MIN_BYTES;
		if (sampled && !checkTextEdges(table, query, text)) return false;
		const needsByteLength =
			table && !sampled && text.length * 3 >= PREFILTER_MIN_BYTES;
		if (this.#accelerator && text.length > ASCII_LIMIT && !needsByteLength) {
			const result = this.#nativeOp(this.#accelerator, text, query);
			if (result !== undefined) return result;
		}
		const length = this.#writeString(text);
		if (
			table &&
			!sampled &&
			length >= PREFILTER_MIN_BYTES &&
			!checkByteEdges(table, query, this.#input, length)
		)
			return false;
		return this.#inputOp(ex, this.#encodedKey(length), query);
	}

	#byteOp(buffer: Uint8Array, query: boolean): boolean {
		const ex = this.#exports();
		checkBytes(buffer);
		if (query && this.#empty) return false;
		if (buffer.length === 8) {
			return this.#words(ex, byteWord(buffer, 0), byteWord(buffer, 4), query);
		}
		if (
			buffer.length >= PREFILTER_MIN_BYTES &&
			!this.#checkBuffer(buffer, query)
		)
			return false;
		if (this.#accelerator && buffer.length > 8) {
			const result = this.#nativeOp(this.#accelerator, buffer, query);
			if (result !== undefined) return result;
		}
		return this.#inputOp(ex, this.#byteKey(buffer), query);
	}

	#nativeOp(
		accelerator: Accelerator,
		key: string | Uint8Array,
		query: boolean,
	) {
		if (query) return accelerator.has(key, this.#bits, this.#hashCount);
		const added = accelerator.add(key, this.#bits, this.#hashCount);
		if (added) this.#empty = false;
		return added;
	}

	#checkBuffer(buffer: Uint8Array, query: boolean): boolean {
		if (!this.#prefilter) return true;
		// A worker could change shared bytes between sampling and hashing.
		if (!query && isSharedArrayBuffer(buffer.buffer)) {
			this.#prefilter = undefined;
			return true;
		}
		return checkByteEdges(this.#prefilter, query, buffer, buffer.length);
	}

	#hashOp(ex: WasmExports, key: bigint, query: boolean): boolean {
		if (query)
			return (
				ex.bloom_has_hash(
					key,
					this.#hashCount,
					this.#bitCount,
					this.#bitsetPtr,
				) === 1
			);
		ex.bloom_add_hash(key, this.#hashCount, this.#bitCount, this.#bitsetPtr);
		this.#empty = false;
		return true;
	}

	addString(text: string) {
		this.#stringOp(text, false);
	}

	hasString(text: string): boolean {
		return this.#stringOp(text, true);
	}

	add(buffer: Uint8Array) {
		this.#byteOp(buffer, false);
	}

	has(buffer: Uint8Array): boolean {
		return this.#byteOp(buffer, true);
	}

	/** Hash once when the same key will be used in multiple operations. */
	prepare(key: string | Uint8Array): PreparedKey {
		const ex = this.#exports();
		if (typeof key !== "string") checkBytes(key);
		const value =
			typeof key === "string"
				? (this.#accelerator?.hashString(key) ??
					this.#encodedKey(this.#writeString(key)))
				: this.#byteKey(key);
		if (typeof value === "bigint") return value as PreparedKey;
		return BigInt.asUintN(
			64,
			ex.bloom_hash(this.#bufferPtr, value),
		) as PreparedKey;
	}

	addPrepared(key: PreparedKey): void {
		checkPrepared(key);
		// A digest alone cannot populate the edge table.
		this.#prefilter = undefined;
		this.#hashOp(this.#exports(), key, false);
	}

	hasPrepared(key: PreparedKey): boolean {
		checkPrepared(key);
		return this.#hashOp(this.#exports(), key, true);
	}

	/** Insert strings or consecutive fixed-width byte records. */
	addMany(keys: readonly string[]): void;
	addMany(data: Uint8Array, width: number): void;
	addMany(keys: readonly string[] | Uint8Array, width?: number): void {
		this.#batch(keys, width, false);
	}

	/** Return a byte per key in input order (0 absent, 1 possibly present). */
	hasMany(keys: readonly string[]): Uint8Array;
	hasMany(data: Uint8Array, width: number): Uint8Array;
	hasMany(keys: readonly string[] | Uint8Array, width?: number): Uint8Array {
		return this.#batch(keys, width, true);
	}

	#batch(
		keys: readonly string[] | Uint8Array,
		width: number | undefined,
		query: boolean,
	): Uint8Array {
		this.#exports();
		if (isUint8Array(keys)) {
			if (
				!width ||
				!Number.isSafeInteger(width) ||
				width < 1 ||
				keys.length % width !== 0
			) {
				throw new RangeError(
					"Expected complete records of a positive integer width",
				);
			}
			return this.#packed(keys, width, query);
		}
		if (!Array.isArray(keys) || width !== undefined)
			throw new TypeError("Expected a string array or packed bytes");
		return this.#strings(keys, query);
	}

	#packed(keys: Uint8Array, width: number, query: boolean): Uint8Array {
		const results = query ? new Uint8Array(keys.length / width) : EMPTY;
		if (!keys.length || (query && this.#empty)) return results;
		if (
			(width >= NATIVE_THRESHOLD && (this.#accelerator || nativeHash())) ||
			(this.#prefilter && width >= PREFILTER_MIN_BYTES)
		) {
			for (let pos = 0; pos < keys.length; pos += width) {
				const key = keys.subarray(pos, pos + width);
				if (query) results[pos / width] = Number(this.has(key));
				else this.add(key);
			}
			return results;
		}
		const size = Math.max(
			width,
			Math.floor(PACKED_BATCH_BYTES / width) * width,
		);
		const needed = Math.min(keys.length, size);
		if (needed > this.#input.length) this.#growInput(needed);
		for (let pos = 0; pos < keys.length; pos += size) {
			const chunk = keys.length <= size ? keys : keys.subarray(pos, pos + size);
			this.#input.set(chunk);
			this.#runBatch(width, chunk.length / width, results, pos / width);
		}
		return results;
	}

	#strings(keys: readonly string[], query: boolean): Uint8Array {
		for (let i = 0; i < keys.length; i++) {
			if (typeof keys[i] !== "string") throw new TypeError("Expected a string");
		}
		const results = query ? new Uint8Array(keys.length) : EMPTY;
		if (query && this.#empty) return results;
		for (let pos = 0; pos < keys.length; pos += STRING_BATCH_SIZE) {
			const group = keys.slice(pos, pos + STRING_BATCH_SIZE);
			let chars = 0;
			for (const text of group) chars += text.length;
			// Joining ASCII keys lets Node encode them in one pass. Non-ASCII
			// keys need independent encoding, especially unpaired surrogates.
			const needsEdges =
				this.#prefilter &&
				chars >= PREFILTER_MIN_BYTES &&
				group.some((key) => key.length >= PREFILTER_MIN_BYTES);
			const joined =
				chars <= PAGE_BYTES && !needsEdges ? group.join("") : undefined;
			if (joined === undefined || Buffer.byteLength(joined) !== chars) {
				for (let i = 0; i < group.length; i++) {
					if (query) results[pos + i] = Number(this.hasString(group[i]));
					else this.addString(group[i]);
				}
				continue;
			}
			const header = group.length * 4;
			if (chars + header > this.#input.length) this.#growInput(chars + header);
			const lengths = new DataView(this.#input.buffer, this.#bufferPtr, header);
			for (let i = 0; i < group.length; i++)
				lengths.setUint32(i * 4, group[i].length, true);
			this.#input.write(joined, header);
			this.#runBatch(0, group.length, results, pos);
		}
		return results;
	}

	#runBatch(width: number, count: number, results: Uint8Array, pos: number) {
		const query = results.length !== 0;
		this.#exports().bloom_many(
			this.#bufferPtr,
			width,
			count,
			this.#hashCount,
			this.#bitCount,
			this.#bitsetPtr,
			Number(query),
		);
		if (query) results.set(this.#input.subarray(0, count), pos);
		else this.#empty = false;
	}

	export(): Uint8Array {
		this.#exports();
		const exportBuffer = new ArrayBuffer(HEADER_LENGTH + this.#byteCount);
		const exportView8 = new Uint8Array(exportBuffer);
		exportView8.set(MAGIC, 0);
		const headerView = new DataView(exportBuffer, MAGIC.length, 8);
		headerView.setUint32(0, this.#bitCount, true);
		headerView.setUint32(4, this.#hashCount, true);
		exportView8.set(this.#bits, HEADER_LENGTH);
		return exportView8;
	}

	static async import(
		exportedBloomFilter: Uint8Array,
	): Promise<FastBloomFilter> {
		if (!isUint8Array(exportedBloomFilter)) {
			throw new TypeError("Expected a Uint8Array");
		}
		const { buffer, byteOffset, byteLength } = exportedBloomFilter;
		if (byteLength < HEADER_LENGTH) {
			throw new Error("Bloom filter export is truncated");
		}
		const magicView = new Uint8Array(buffer, byteOffset, MAGIC.length);
		for (let i = 0; i < MAGIC.length; i += 1) {
			if (magicView[i] !== MAGIC[i]) {
				throw new Error("Invalid magic number");
			}
		}

		const headerView = new DataView(buffer, byteOffset + MAGIC.length, 8);
		const bitCount = headerView.getUint32(0, true);
		const hashCount = headerView.getUint32(4, true);
		FastBloomFilter.assertValidParameters(bitCount, hashCount);

		if (bitCount % WORD_BITS !== 0) {
			throw new Error("Serialized bitCount must be a multiple of 32");
		}
		const expectedByteCount = bitCount / 8;
		const payloadLength = byteLength - HEADER_LENGTH;
		if (payloadLength !== expectedByteCount) {
			throw new Error("Bloom filter payload has unexpected length");
		}

		const data = new Uint8Array(
			buffer,
			byteOffset + HEADER_LENGTH,
			payloadLength,
		);
		// Copy directly into WASM once loaded. On cold start, preserve the
		// payload before yielding control back to the caller.
		const payload = modules ? data : data.slice();
		const module = modules ?? (await loadModules());
		return new FastBloomFilter(bitCount, hashCount, module, payload);
	}

	dispose() {
		const ex = this.#ex;
		if (!ex) return;
		this.#ex = undefined;
		this.#prefilter = undefined;
		this.#input = EMPTY;
		this.#bits = EMPTY;
		// Recycle at most one single-page instance. Clear both the bitset
		// and input space. Larger memories are released for collection.
		if (!spareInstance && ex.memory.buffer.byteLength === PAGE_BYTES) {
			new Uint8Array(ex.memory.buffer, this.#bitsetPtr).fill(0);
			spareInstance = ex;
		}
	}
}

type WriteAscii = (text: string, length: number, input: number) => number;
type WasmExports = {
	write_ascii?: WriteAscii;
	_initialize: () => void;
	memory: WebAssembly.Memory;
	__heap_base: WebAssembly.Global<"i32">;
	bloom_hash: (data: number, len: number) => bigint;
	bloom_add_hash: (key: bigint, k: number, bits: number, set: number) => void;
	bloom_has_hash: (key: bigint, k: number, bits: number, set: number) => number;
	bloom_many: (
		data: number,
		width: number,
		count: number,
		k: number,
		bits: number,
		set: number,
		query: number,
	) => void;
	bloom_add8: (
		lo: number,
		hi: number,
		k: number,
		bits: number,
		set: number,
	) => void;
	bloom_has8: (
		lo: number,
		hi: number,
		k: number,
		bits: number,
		set: number,
	) => number;
	bloom_add: (
		dataPtr: number,
		len: number,
		k: number,
		bitCount: number,
		bitset32Ptr: number,
	) => void;
	bloom_has: (
		dataPtr: number,
		len: number,
		k: number,
		bitCount: number,
		bitset32Ptr: number,
	) => number;
};
