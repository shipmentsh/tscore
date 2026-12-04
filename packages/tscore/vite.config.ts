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
  test: { include: ["test/*.test.ts"] },
  pack: {
    entry: ["cli/index.ts", "cli/dev/cores/index.ts", "cli/dev/cores/worker.ts", "cli/vite.ts"],
    format: "esm",
    platform: "node",
    unbundle: true,
    // The types are the .ts sources package.json points at.
    dts: false,
  },
});
