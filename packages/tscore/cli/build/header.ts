import { join } from "node:path";

import { write } from "../files.ts";
import { header, moduleMap } from "../generate/library.ts";
import type { Project } from "./project.ts";

/** Writes the C header with its module map, and returns the folder they're in. */
export function writeHeader(project: Project): string {
  const include = join(project.root, ".tscore", "include", project.module);
  write(join(include, `${project.name}.h`), header(project.name));
  write(join(include, "module.modulemap"), moduleMap(project.name, project.module));
  return include;
}
