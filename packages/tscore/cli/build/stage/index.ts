// The stage: the core's files as scriptc compiles them, in .tscore/stage.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { BuildError } from "../../errors.ts";
import { importPath, posix, tscoreSpecifier, write } from "../../files.ts";
import { controlToken } from "../../control/token.ts";
import { entryFile } from "../../generate/entry.ts";
import { nativesFile } from "../../generate/forwarders.ts";
import { nodeFile } from "../../generate/node.ts";
import { profile } from "../../generate/library.ts";
import { nativeCalls } from "../../surface/natives.ts";
import type { Surface } from "../../surface/types.ts";
import type { Project } from "../project.ts";
import { packageJson, tsconfig } from "./configs.ts";
import { stagedFile } from "./core-file.ts";
import { nativeImports } from "./native-imports.ts";
import { sourcePackages, stagePackage } from "./packages.ts";

/** What scriptc compiles: its files' text by path, the folders it links, and the core's own file behind each staged one. */
export type Stage = {
  dir: string;
  files: Map<string, string>;
  links: Map<string, string>;
  /** suffix is the imports added after the text, or nothing when the text itself was changed. */
  sources: Map<string, { file: string; text: string; suffix: string | undefined }>;
};

let last: Stage | undefined;

/** The dev stage this process made last, which the next save builds from. */
export const lastStage = () => last;
export const keepStage = (staged: Stage | undefined) => void (last = staged);

/** Stages the core in .tscore/stage. Returns the folder. */
export function stage(project: Project, surface: Surface, dev: boolean): string {
  const staged = stageOf(project, surface, dev);
  writeStage(staged);
  keepStage(dev ? staged : undefined);
  return staged.dir;
}

/** Writes what changed and removes what's gone: rewriting every file slows the build that follows by a quarter. */
export function writeStage({ dir, files, links }: Pick<Stage, "dir" | "files" | "links">) {
  if (existsSync(dir)) clear(dir);
  // One folder at a time: a recursive readdir follows links, into packages that aren't the stage's to clear.
  function clear(folder: string) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) clear(path);
      else if (!(entry.isSymbolicLink() ? links : files).has(relative(dir, path))) rmSync(path);
    }
  }
  for (const [path, text] of files) write(join(dir, path), text);
  for (const [path, folder] of links) {
    const link = join(dir, path);
    if (existsSync(link) && realpathSync(link) === folder) continue;
    rmSync(link, { force: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(folder, link, "junction");
  }
}

export function sameStage(a: Stage, b: Stage): boolean {
  const same = (x: Map<string, string>, y: Map<string, string>) =>
    x.size === y.size && [...x].every(([path, text]) => y.get(path) === text);
  return same(a.files, b.files) && same(a.links, b.links);
}

/** The core's own files and its source packages', with the files scriptc builds them from. */
export function stageOf(project: Project, surface: Surface, dev: boolean): Stage {
  const dir = join(project.root, ".tscore", "stage");
  const tscore = tscoreSpecifier(project.root);
  const staged: Stage = { dir, files: new Map(), links: new Map(), sources: new Map() };
  const checker = project.program.getTypeChecker();
  const natives = nativeCalls(project.program, checker);
  const packageOf = sourcePackages(project.root);
  /** Each staged folder's source, for scriptc's profile. */
  const sources: Record<string, string> = {};
  for (const file of project.program.getSourceFiles()) {
    const path = relative(project.root, file.fileName);
    if (file.isDeclarationFile) continue;
    if (path.startsWith("..") || isAbsolute(path)) {
      if (project.program.isSourceFileFromExternalLibrary(file)) continue;
      throw new BuildError([
        {
          file: file.fileName,
          line: 1,
          column: 1,
          message: `the core reaches ${posix(path)}, outside ${project.root}: tscore compiles the core's files from its own folder; move it in, or make it a package the core depends on`,
          id: "outside-root",
        },
      ]);
    }
    if (path.startsWith(`node_modules${sep}`)) {
      const pkg = packageOf(file.fileName);
      if (!pkg) continue;
      if (!(posix(pkg) in sources)) {
        stagePackage(project.root, staged, pkg);
        sources[posix(pkg)] = posix(relative(dir, realpathSync(join(project.root, pkg))));
      }
    } else {
      const top = path.split(sep)[0]!;
      sources[posix(top)] = posix(join("..", "..", top));
    }
    const { text, suffix } = stagedFile(file, path, project.program, checker, natives, tscore);
    staged.files.set(path, text);
    staged.sources.set(path, { file: file.fileName, text: file.text, suffix });
  }
  const entry = importPath(".", relative(project.root, project.entry));
  if (natives.length > 0)
    staged.files.set("natives.ts", nativesFile(surface, nativeImports(project, surface), tscore));
  staged.files.set(
    "entry.ts",
    entryFile(surface, entry, dev, dev ? controlToken(project) : null, tscore),
  );
  staged.files.set("profile.json", JSON.stringify(profile(project.name, dev, sources), null, 2));
  staged.files.set("node.ts", nodeFile(dev, tscore));
  staged.files.set("package.json", packageJson(project.name));
  staged.files.set("tsconfig.json", tsconfig(project.options, project.root));
  return staged;
}
