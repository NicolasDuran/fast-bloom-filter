import npm_bloomit from "@ably/bloomit";
import npm_bloom_filter from "bloom-filter";
import npm_bloom_filters from "bloom-filters";
import { BloomFilter as npmBloomFilter } from "bloomfilter";
import FastBloomFilter from "../src/bloomfilter.js";

export type AdapterInstance = {
	addString?: (s: string) => void;
	hasString?: (s: string) => boolean;
	addBuffer?: (b: Buffer) => void;
	hasBuffer?: (b: Buffer) => boolean;
	dispose?: () => void;

	// Required meta
	bits: () => number;
	k: () => number;
};
export type Adapter = {
	name: string;
	supportsBuffer: boolean;
	create: (opts: {
		bits: number;
		k: number;
		N: number;
	}) => Promise<AdapterInstance>;
};

const adapter_npm_bloom_filters: Adapter = {
	name: "bloom-filters",
	supportsBuffer: true,
	async create({ bits, k }) {
		const inst = new npm_bloom_filters.BloomFilter(bits, k);
		return {
			addString: (s) => inst.add(s),
			hasString: (s) => inst.has(s),
			addBuffer: (b) => inst.add(b),
			hasBuffer: (b) => inst.has(b),
			bits: () => inst.size,
			k: () => inst._nbHashes,
		};
	},
};

const adapterBloomFilter: Adapter = {
	name: "bloomfilter",
	supportsBuffer: false,
	async create({ bits, k }) {
		const inst = new npmBloomFilter(bits, k);
		return {
			addString: (s) => inst.add(s),
			hasString: (s) => inst.test(s),
			bits: () => inst.buckets.length * 32,
			k: () => (inst as npmBloomFilter & { k: number }).k,
		};
	},
};

const adapterFastBloomFilter: Adapter = {
	name: "FastBloomFilter",
	supportsBuffer: true,
	async create({ bits, k }) {
		const inst = await FastBloomFilter.create(bits, k);
		return {
			addString: (s: string) => inst.addString(s),
			hasString: (s: string) => inst.hasString(s),
			addBuffer: (b: Buffer) => inst.add(b),
			hasBuffer: (b: Buffer) => inst.has(b),
			dispose: () => inst.dispose(),
			bits: () => inst.bitCount,
			k: () => inst.hashCount,
		};
	},
};

const adapter_npm_bloom_filter: Adapter = {
	name: "bloom-filter",
	supportsBuffer: true,
	async create({ bits, k }) {
		const inst = new npm_bloom_filter({
			vData: Buffer.alloc(bits / 8),
			nHashFuncs: k,
			nTweak: 2147483649,
			nFlags: 0,
		});
		return {
			addString: (s: string) => inst.insert(Buffer.from(s)),
			hasString: (s: string) => inst.contains(Buffer.from(s)),
			addBuffer: (b: Buffer) => inst.insert(b),
			hasBuffer: (b: Buffer) => inst.contains(b),
			bits: () => inst.toObject().vData.length * 8,
			k: () => inst.toObject().nHashFuncs,
		};
	},
};

const adapter_npm_bloomit: Adapter = {
	name: "@ably/bloomit",
	supportsBuffer: true,
	async create({ bits, k }) {
		const inst = new npm_bloomit.BloomFilter(bits, k);
		return {
			addString: (s: string) => inst.add(s),
			hasString: (s: string) => inst.has(s),
			addBuffer: (b) => inst.add(b),
			hasBuffer: (b) => inst.has(b),
			bits: () => inst.size,
			k: () => inst.nbHashes,
		};
	},
};

export const ADAPTERS: Adapter[] = [
	adapterFastBloomFilter,
	adapterBloomFilter,
	adapter_npm_bloom_filters,
	adapter_npm_bloom_filter,
	adapter_npm_bloomit,
];
