import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import type { Stage } from "./index.ts";

/**
 * A package scriptc compiles from its TypeScript ("scriptc": { "source": true }): its files are staged like the
 * core's, so its fetch and timers are tscore's too. tscore itself is left where it is. Gives a file's package folder under
 * the root, reading each folder's package.json once.
 */
export function sourcePackages(root: string): (file: string) => string | null {
  const known = new Map<string, string | null>();
  const packageOf = (folder: string): string | null => {
    if (!relative(root, folder).startsWith(`node_modules${sep}`)) return null;
    const cached = known.get(folder);
    if (cached !== undefined) return cached;
    const manifest = join(folder, "package.json");
    const pkg = existsSync(manifest)
      ? (JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; scriptc?: { source?: boolean } })
      : undefined;
    const found = !pkg
      ? packageOf(dirname(folder))
      : pkg.scriptc?.source === true && pkg.name !== "@shipmentsh/tscore"
        ? relative(root, folder)
        : null;
    known.set(folder, found);
    return found;
  };
  return (file) => packageOf(dirname(file));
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
