// The CLI and compiled runtime for npm: plain JavaScript in dist/ (and unbundled runtime + .d.mts in dist/runtime/),
// beside the TypeScript runtime in src/ that local dev and scriptc compile directly.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { defineConfig } from "vite-plus";

const sqliteWasm = join(
  dirname(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/package.json")),
  "dist",
);

const ignore = [
  "**/node_modules/**",
  "dist/**",
  "scriptc/**",
  "hosts/**",
  "**/build/**",
  "**/*.md",
];

export default defineConfig({
  fmt: { printWidth: 100, sortImports: true, ignorePatterns: ignore },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    options: { typeAware: true, typeCheck: true },
    ignorePatterns: ignore,
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
  },
  // Tests compile cores from source, as scriptc does, so a core's "tscore" is the same runtime the tests import.
  ssr: { resolve: { conditions: ["scriptc", "module", "node", "development|production"] } },
  test: { include: ["test/*.test.ts"] },
  pack: [
    {
      entry: ["cli/index.ts", "cli/dev/cores/index.ts", "cli/dev/cores/worker.ts"],
      outDir: "dist",
      format: "esm",
      platform: "node",
      unbundle: true,
      dts: false,
      clean: true,
    },
    {
      entry: ["cli/vite.ts"],
      outDir: "dist",
      format: "esm",
      platform: "node",
      unbundle: true,
      dts: true,
      clean: false,
    },
    {
      entry: [
        "src/index.ts",
        "src/index.web.ts",
        "src/react.ts",
        "src/web.ts",
        "src/native.ts",
        "src/testing.ts",
        "src/node.ts",
      ],
      outDir: "dist/runtime",
      format: "esm",
      platform: "node",
      unbundle: true,
      dts: true,
      clean: false,
      plugins: [
        {
          name: "tscore-worker-ext",
          transform(code, id) {
            if (!id.endsWith("browser/owner.ts")) return null;
            return code.replace('new URL("./worker.ts"', 'new URL("./worker.mjs"');
          },
        },
      ],
    },
    // The browser worker with sqlite-wasm in it, beside the files sqlite-wasm loads by URL. Bundlers follow every
    // `new URL(...)`, and sqlite-wasm's own sqlite3-worker1.mjs builds one Turbopack can't follow, so tscore, which
    // never starts that worker, ships an empty one in its place.
    {
      entry: ["src/browser/worker.ts"],
      outDir: "dist/runtime/browser",
      format: "esm",
      platform: "browser",
      fixedExtension: true,
      deps: { alwaysBundle: ["@sqlite.org/sqlite-wasm"] },
      dts: false,
      clean: false,
      copy: ["sqlite3.wasm", "sqlite3-opfs-async-proxy.js"].map((file) => join(sqliteWasm, file)),
      plugins: [
        {
          name: "tscore-sqlite-worker1",
          generateBundle() {
            this.emitFile({
              type: "asset",
              fileName: "sqlite3-worker1.mjs",
              source: "// sqlite-wasm's worker API, which tscore never starts.\n",
            });
          },
        },
      ],
    },
  ],
});
