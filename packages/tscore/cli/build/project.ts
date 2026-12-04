import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { fail } from "../errors.ts";
import { createProgram, optionsOf, ts } from "../syntax.ts";

/** A core's app: its package root, its entry, the names its native code uses, its compiler options, and its TypeScript program, made when first read. */
export type Project = {
  root: string;
  entry: string;
  name: string;
  className: string;
  module: string;
  options: ts.CompilerOptions;
  program: ts.Program;
  dispose(): void;
};

export function loadProject(from: string, entryPath?: string): Project {
  const root = packageRoot(from);
  const entry = resolve(root, entryPath ?? join("core", "index.ts"));
  if (!existsSync(entry))
    fail(`no core at ${entry}: pass its path, or put it at core/index.ts`, "project");
  const name = nameOf(join(root, "package.json"));
  const className = `${name.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase())}Core`;
  const options = compilerOptions(root);
  let program: ts.Program | undefined;
  return {
    root,
    entry,
    name,
    className,
    module: `${className}C`,
    options,
    get program() {
      return (program ??= createProgram(root, entry, options));
    },
    dispose: () => program?.dispose(),
  };
}

/** The nearest folder with a package.json. */
function packageRoot(from: string): string {
  let root = resolve(from);
  while (!existsSync(join(root, "package.json"))) {
    if (dirname(root) === root)
      fail(
        `no package.json in ${from} or above it: run tscore in an app's folder, or make one with npm create tscore`,
        "project",
      );
    root = dirname(root);
  }
  return root;
}

/** The package's name as C, Swift and Kotlin can spell it: @scope/my-app is my_app. */
function nameOf(manifest: string): string {
  let pkg: { name?: string };
  try {
    pkg = JSON.parse(readFileSync(manifest, "utf8"));
  } catch (error) {
    return fail(`${manifest} isn't JSON: ${(error as Error).message}`, "project");
  }
  const name = (pkg.name ?? "core")
    .replace(/^@[^/]+\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(name))
    fail(
      `${manifest}'s name has to start with a letter: it names the core's C symbols and classes`,
      "project",
    );
  return name;
}

/** The tsconfig.json at the root or above it, with what the checker and the stage need. */
function compilerOptions(root: string): ts.CompilerOptions {
  let config: string | undefined;
  for (let folder = root; !config; folder = dirname(folder)) {
    if (existsSync(join(folder, "tsconfig.json"))) config = join(folder, "tsconfig.json");
    if (dirname(folder) === folder) break;
  }
  const options = optionsOf(config);
  // Symlinks kept, so a workspace package's files stay under node_modules, where the stage puts them too. A package's
  // "scriptc" export is the one scriptc compiles, so it's the one checked and staged. Optional fields are read from
  // their `| undefined`, and scriptc checks with strict null checks too.
  return {
    ...options,
    strictNullChecks: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    preserveSymlinks: true,
    allowImportingTsExtensions: true,
    customConditions: [...(options.customConditions ?? []), "scriptc"],
  };
}

/** Every file the core is compiled from, for a build system to watch. */
export function sourcesOf(project: Project): string[] {
  return project.program
    .getSourceFiles()
    .filter((file) => !file.isDeclarationFile)
    .map((file) => file.fileName);
}
