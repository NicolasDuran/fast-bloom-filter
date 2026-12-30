import assert from "node:assert/strict";
import test from "node:test";
import { ADAPTERS, type Adapter } from "./adapters";
import { benchAdapterScenario } from "./bench";

const scenario = {
	name: "tiny",
	bits: 2048,
	k: 4,
	N: 2,
	dataKind: "strings",
} as const;
const dataset = {
	presentStr: ["abcd", "efgh"],
	absentStr: ["ijkl", "mnop"],
	presentBuf: [],
	absentBuf: [],
};

test("adapters distinguish same-length nonnumeric strings", async () => {
	for (const adapter of ADAPTERS) {
		const row = await benchAdapterScenario(adapter, scenario, dataset, 1);
		assert.equal(row.fp, 0, adapter.name);
	}
});

test("insertion runs use fresh filters and discard results with missing hits", async () => {
	let disposed = 0;
	const adapter: Adapter = {
		name: "reference set",
		supportsBuffer: false,
		async create({ bits, k }) {
			const seen = new Set<string>();
			return {
				bits: () => bits,
				k: () => k,
				addString(value) {
					assert.equal(seen.has(value), false);
					seen.add(value);
				},
				hasString: (value) => seen.has(value),
				dispose: () => {
					disposed++;
				},
			};
		},
	};
	await benchAdapterScenario(adapter, scenario, dataset, 2);
	assert.equal(disposed, 3); // Warmup and two timed runs.
	const broken: Adapter = {
		...adapter,
		async create(options) {
			return {
				...(await adapter.create(options)),
				hasString: (value: string) => value === "abcd",
			};
		},
	};
	await assert.rejects(
		benchAdapterScenario(broken, scenario, dataset, 1),
		/Expected 2 hits, got 1/,
	);
	assert.equal(disposed, 5);
});
