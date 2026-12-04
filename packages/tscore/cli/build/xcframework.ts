import { cpSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { fail } from "../errors.ts";
import type { Surface } from "../surface/types.ts";
import { run } from "../tools.ts";
import { buildCore } from "./core.ts";
import { writeHeader } from "./header.ts";
import type { Project } from "./project.ts";

/** Every Apple slice of the core in one XCFramework, its header and module map in a folder of their own, to ship without tscore. */
export async function packXCFramework(
  project: Project,
  surface: Surface,
  outDir: string,
  dev: boolean,
): Promise<string> {
  const archives = await buildCore(project, surface, ["ios", "ios-simulator", "macos"], dev);
  const headers = join(project.root, ".tscore", "xcframework-headers");
  rmSync(headers, { recursive: true, force: true });
  cpSync(writeHeader(project), join(headers, project.module), { recursive: true });
  const framework = join(resolve(outDir), `${project.className}.xcframework`);
  rmSync(framework, { recursive: true, force: true });
  const { code, output } = await run([
    "xcodebuild",
    "-create-xcframework",
    ...archives.flatMap((archive) => ["-library", archive, "-headers", headers]),
    "-output",
    framework,
  ]);
  if (code !== 0) fail(`xcodebuild couldn't make the XCFramework:\n${output}`, "link");
  for (const archive of archives)
    cpSync(
      join(dirname(archive), "ACKNOWLEDGEMENTS.txt"),
      join(outDir, `ACKNOWLEDGEMENTS-${basename(dirname(archive))}.txt`),
    );
  return framework;
}
