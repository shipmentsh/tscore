import { join } from "node:path";

import type { Project } from "../build/project.ts";
import { nativeImports } from "../build/stage/native-imports.ts";
import { controlToken } from "../control/token.ts";
import { importPath, sourceDir, write } from "../files.ts";
import { entryFile } from "../generate/entry.ts";
import { devTscore, nativesFile } from "../generate/forwarders.ts";
import { nodeFile } from "../generate/node.ts";
import type { Surface } from "../surface/types.ts";

/** Writes what the Node core's bundle starts from into .tscore/dev: the entry, the Node names, and the app's own tscore.
 * Returns whether any of it changed. */
export function writeDevStage(project: Project, surface: Surface): boolean {
  const dir = join(project.root, ".tscore", "dev");
  const from = (file: string) => importPath(dir, file);
  const files = {
    "entry.ts": entryFile(surface, from(project.entry), true, controlToken(project)),
    "node.ts": nodeFile(true),
    "natives.ts": nativesFile(surface, nativeImports(project, surface, from)),
    "tscore.ts": devTscore(surface, from(join(sourceDir, "index.ts"))),
  };
  return Object.entries(files)
    .map(([name, text]) => write(join(dir, name), text))
    .includes(true);
}
