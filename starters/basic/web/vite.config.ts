import { tscore } from "tscore/vite";
import vinext from "vinext";
import { defineConfig, searchForWorkspaceRoot } from "vite-plus";

import web from "./package.json" with { type: "json" };

const generated = [".next/**", "dist/**", "next-env.d.ts"];

export default defineConfig({
  plugins: [vinext(), tscore()],
  // The core is in ../core, and imports the same tscore as the page.
  server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), ".."] } },
  resolve: { dedupe: ["tscore"], tsconfigPaths: true },
  // system.appVersion in the core, like the version in the Apple and Android projects.
  define: { "import.meta.env.VITE_APP_VERSION": JSON.stringify(web.version) },
  fmt: { printWidth: 100, sortImports: true, ignorePatterns: [...generated, "**/*.md"] },
  lint: {
    options: { typeAware: true, typeCheck: true },
    ignorePatterns: generated,
  },
});
