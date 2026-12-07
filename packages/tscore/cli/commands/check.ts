import { existsSync } from "node:fs";

import type { Values } from "../args.ts";
import { readablePart } from "../build/check.ts";
import { checkCompiles } from "../build/core.ts";
import { loadProject, type Project } from "../build/project.ts";
import { BuildError } from "../errors.ts";
import { describe, type Problem } from "../surface/problems.ts";
import type { Surface } from "../surface/types.ts";
import { checked } from "./checked.ts";

/** tscore check: the core's API, and what scriptc can't compile of it. */
export async function check(values: Values, [entry]: string[]) {
  const project = loadProject(process.cwd(), entry);
  const surface = await checkedOrAll(project);
  const warnings = await checkCompiles(project, surface);
  if (values.json) return console.log(JSON.stringify({ ok: true, ...surface, warnings }, null, 2));
  if (warnings.length > 0) console.error(describe(warnings, "warning"));
  const { functions, states, events, models } = surface;
  console.log(
    `${project.className}: ${functions.length} functions, ${states.length} states, ${events.length} events, ${models.length} screen models`,
  );
}

/**
 * The surface, or every problem in one run: a surface problem doesn't stop scriptc compiling what of the core reads. Type
 * errors stop it, as scriptc would report them again.
 */
export async function checkedOrAll(project: Project): Promise<Surface> {
  try {
    return checked(project);
  } catch (error) {
    if (!(error instanceof BuildError) || error.problems.some(({ id }) => id.startsWith("TS")))
      throw error;
    const at = (problem: Problem) => `${problem.file}:${problem.line}:${problem.column}`;
    const seen = new Set(error.problems.map(at));
    const fresh = (found: Problem[]) =>
      // Files only the stage has, such as the generated entry, would point nowhere.
      found.filter((problem) => existsSync(problem.file) && !seen.has(at(problem)));
    let compiled: Pick<BuildError, "problems" | "warnings">;
    try {
      compiled = { problems: [], warnings: await checkCompiles(project, readablePart(project)) };
    } catch (failed) {
      if (!(failed instanceof BuildError)) throw error;
      compiled = failed;
    }
    throw new BuildError(
      [...error.problems, ...fresh(compiled.problems)],
      fresh(compiled.warnings),
    );
  }
}
