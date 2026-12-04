// Compiling a core: staged, then built by scriptc for each target, one build at a time per project.
import { basename, join } from "node:path";

import { describe, type Problem } from "../surface/problems.ts";
import type { Surface } from "../surface/types.ts";
import { compile } from "./compile.ts";
import { lock } from "./lock.ts";
import type { Project } from "./project.ts";
import { stage } from "./stage/index.ts";
import { archiveOf, hostTarget, type Target } from "./targets.ts";

type Built = { archives: string[]; warnings: Problem[] };

/** Compiles the core for each target. Returns each target's archive, and prints the lines that throw if they run. */
export async function buildCore(
  project: Project,
  surface: Surface,
  targets: Target[],
  dev: boolean,
): Promise<string[]> {
  return shown(await withStage(project, surface, dev, (dir) => compileIn(project, dir, targets, dev)));
}

/**
 * What scriptc refuses in the core, found by a dev build for this system, and its warnings: the lines it compiled to
 * throws instead, which fail only if they run (mostly in packages' JavaScript), and the ones that can behave differently
 * from Node. Its coverage command judges a program as an executable, which may run packages in Node or refuse what a
 * library takes, so only a library build is exact.
 */
export async function checkCompiles(project: Project, surface: Surface): Promise<Problem[]> {
  // Beside the app's own archive, which may be a stand-in.
  const out = join(project.root, ".tscore", "check", basename(archiveOf(project, hostTarget, true)));
  return withStage(
    project,
    surface,
    true,
    async (dir) => (await compile(project, dir, hostTarget, out)).warnings,
  );
}

/** Compiles a stage for each target, with each line's warning once. */
export async function compileIn(
  project: Project,
  dir: string,
  targets: Target[],
  dev: boolean,
  signal?: AbortSignal,
): Promise<Built> {
  const archives: string[] = [];
  const warnings = new Map<string, Problem>();
  for (const target of targets) {
    const out = archiveOf(project, target, dev);
    const built = await compile(project, dir, target, out, signal);
    archives.push(built.archive);
    for (const problem of built.warnings)
      warnings.set(`${problem.file}:${problem.line}:${problem.column}`, problem);
  }
  return { archives, warnings: [...warnings.values()] };
}

/** Prints the warnings. Returns the archives. */
export function shown({ archives, warnings }: Built): string[] {
  if (warnings.length > 0) console.error(describe(warnings, "warning"));
  return archives;
}

/** Runs fn on a fresh stage of the core, holding the project's lock. */
async function withStage<T>(
  project: Project,
  surface: Surface,
  dev: boolean,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const release = await lock(project);
  try {
    return await fn(stage(project, surface, dev));
  } finally {
    release();
  }
}
