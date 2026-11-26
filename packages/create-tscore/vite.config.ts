import { defineConfig } from "vite-plus";

import tscore from "../tscore/vite.config.ts";

export default defineConfig({
  fmt: tscore.fmt,
  lint: tscore.lint,
  pack: {
    entry: "src/index.ts",
    format: "esm",
    platform: "node",
    // Bundled, so there's nothing to install before it runs.
    deps: { alwaysBundle: ["@clack/prompts"] },
  },
});
