import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/** tscore's runtime, as the app's build compiles it. */
export const sourceDir = realpathSync(join(import.meta.dirname, "..", "src"));

/** Writes only when the text changed, so Xcode doesn't rebuild what didn't. Returns whether it did. */
export function write(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/** The name the project installed tscore under: "tscore", the alias apps use, or "@shipmentsh/tscore". */
export function tscoreSpecifier(root: string): string {
  for (let folder = root; ; folder = dirname(folder)) {
    if (existsSync(join(folder, "node_modules", "tscore", "package.json"))) return "tscore";
    if (existsSync(join(folder, "node_modules", "@shipmentsh", "tscore", "package.json")))
      return "@shipmentsh/tscore";
    if (dirname(folder) === folder) return "tscore";
  }
}

/** A path with forward slashes, as imports, manifests and generated source spell it on every system. */
export const posix = (path: string) => path.split(sep).join("/");

/** The relative import from one folder to a file, in the stage's own terms. */
export function importPath(from: string, to: string): string {
  const path = posix(relative(from, to));
  return path.startsWith(".") ? path : `./${path}`;
}
