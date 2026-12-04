import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import type { Stage } from "./index.ts";

/**
 * A package scriptc compiles from its TypeScript ("scriptc": { "source": true }), as fdn is: its files are staged like the
 * core's, so its fetch and timers are tscore's too. tscore itself is left where it is. Returns its folder under the root.
 */
export function sourcePackage(root: string, file: string): string | null {
  for (
    let folder = dirname(file);
    relative(root, folder).startsWith(`node_modules${sep}`);
    folder = dirname(folder)
  ) {
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: string;
      scriptc?: { source?: boolean };
    };
    return pkg.scriptc?.source === true && pkg.name !== "@appfoundation/tscore"
      ? relative(root, folder)
      : null;
  }
  return null;
}

/** A source package's manifest, and its own dependencies linked where its staged files find them, as for its type imports. */
export function stagePackage(root: string, staged: Stage, pkg: string) {
  staged.files.set(
    join(pkg, "package.json"),
    readFileSync(join(root, pkg, "package.json"), "utf8"),
  );
  const dependencies = join(realpathSync(join(root, pkg)), "node_modules");
  if (existsSync(dependencies)) staged.links.set(join(pkg, "node_modules"), dependencies);
}
