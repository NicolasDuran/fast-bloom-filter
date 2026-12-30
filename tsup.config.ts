// tsup.config.ts
import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/index.ts"],
	format: ["esm", "cjs"],
	dts: true,
	sourcemap: true,
	clean: true,
	outDir: "dist",
	target: "node22",
	platform: "node",
	// Match the direct CommonJS class export in both .cjs and .d.cts.
	cjsInterop: true,
	esbuildOptions(options, { format }) {
		if (format !== "cjs") return;
		// Always resolve the WASM file relative to this module, even with a DOM.
		options.define = { ...options.define, "import.meta.url": "moduleURL" };
		options.banner = {
			js: '"use strict"; const moduleURL = require("node:url").pathToFileURL(__filename).href;',
		};
		options.footer = { js: "module.exports = module.exports.default;" };
	},
	splitting: false,
});
