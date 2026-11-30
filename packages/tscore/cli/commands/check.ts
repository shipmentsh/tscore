import type { Values } from "../args.ts";
import { checkCompiles } from "../build/core.ts";
import { loadProject } from "../build/project.ts";
import { describe } from "../surface/problems.ts";
import { checked } from "./checked.ts";

/** tscore check: the core's API, and what scriptc can't compile of it. */
export async function check(values: Values, [entry]: string[]) {
  const project = loadProject(process.cwd(), entry);
  const surface = checked(project);
  const warnings = await checkCompiles(project, surface);
  if (values.json) return console.log(JSON.stringify({ ...surface, warnings }, null, 2));
  if (warnings.length > 0) console.error(describe(warnings, "warning"));
  const { functions, states, events, models } = surface;
  console.log(
    `${project.className}: ${functions.length} functions, ${states.length} states, ${events.length} events, ${models.length} screen models`,
  );
}
