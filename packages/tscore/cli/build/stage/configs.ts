import { join } from "node:path";

import { posix, sourceDir } from "../../files.ts";
import type { ts } from "../../syntax.ts";
import { packageNames } from "./web-names.ts";

/** tscore/web's file, which the core's imports of it reach too. */
const webModule = posix(join(sourceDir, "web.ts"));

/**
 * The stage's package.json. The packages the core reaches take tscore's web functions, Node's process, setImmediate and
 * global as browser bundlers give them, and their browser builds as they compile (one of our scriptc patches):
 * scriptc's own timers, crypto, performance and process, and Node's modules, are refused in a library. And a workspace
 * root of its own: scriptc otherwise finds a monorepo's root above, takes a staged package for that workspace's member
 * of the same name, and compiles the member's files instead.
 */
export function packageJson(name: string): string {
  const globals = Object.fromEntries([
    ...[...packageNames].map((name) => [name, webModule]),
    ...["process", "setImmediate", "clearImmediate", "global"].map((name) => [name, "./node.ts"]),
  ]);
  const manifest = {
    name,
    private: true,
    type: "module",
    workspaces: ["packages/*"],
    scriptc: { globals, conditions: ["browser"], nodeTypes: false },
  };
  return JSON.stringify(manifest, null, 2);
}

/** The stage's tsconfig.json: scriptc checks the core's types as it compiles it, with the strictness its own asks for. */
export function tsconfig(options: ts.CompilerOptions): string {
  const checks = Object.fromEntries(
    Object.entries(options).filter(([, value]) => typeof value === "boolean"),
  );
  const compilerOptions = {
    strict: true,
    ...checks,
    target: "es2022",
    module: "esnext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    noEmit: true,
  };
  return JSON.stringify({ compilerOptions }, null, 2);
}
