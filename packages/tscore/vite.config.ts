// The CLI for npm: plain JavaScript in dist/, beside the TypeScript runtime in src/ that apps' builds compile.
import { defineConfig } from "vite-plus";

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
  // The runtime and surface tests, and the starter's own, under its config.
  test: { projects: [{ test: { name: "tscore", include: ["test/*.test.ts"] } }, "starter"] },
  pack: {
    entry: ["cli/index.ts", "cli/create.ts", "cli/cores.ts", "cli/core-worker.ts"],
    format: "esm",
    platform: "node",
    unbundle: true,
  },
});
