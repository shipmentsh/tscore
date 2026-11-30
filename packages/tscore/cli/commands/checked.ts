import { writeSurface } from "../build/apis.ts";
import { check } from "../build/check.ts";
import type { Project } from "../build/project.ts";
import type { Surface } from "../surface/types.ts";

/**
 * The core's surface, with its manifest written. scriptc reports type errors as it compiles the core, which every command
 * does but generate and a stand-in's build, so only those pass types.
 */
export function checked(project: Project, types = false): Surface {
  const surface = check(project, types);
  writeSurface(project, surface);
  return surface;
}
