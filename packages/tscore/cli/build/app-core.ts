// The core an app's build links: compiled, or a stand-in, which takes a tenth of a second.
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { ndkTool } from "../android/sdk.ts";
import { runningDev } from "../dev/reach.ts";
import { fail } from "../errors.ts";
import { write } from "../files.ts";
import { standInFile } from "../generate/library.ts";
import type { Surface } from "../surface/types.ts";
import { run } from "../tools.ts";
import { buildCore } from "./core.ts";
import { writeHeader } from "./header.ts";
import { msvc } from "./link/windows.ts";
import type { Project } from "./project.ts";
import { hasScriptc } from "./scriptc.ts";
import { appleTargets, archiveOf, type Target } from "./targets.ts";

/** Whether a debug build for the target gets a stand-in: its core runs in tscore dev, which is running, or is all there is. */
export function standsIn(project: Project, target: Target, dev: boolean): boolean {
  // A phone can't reach tscore dev, so its core is compiled.
  return dev && target !== "ios" && (runningDev(project) !== undefined || !hasScriptc());
}

/** An app build's core for one target. Returns its archive. */
export async function buildAppCore(
  project: Project,
  surface: Surface,
  target: Target,
  dev: boolean,
): Promise<string> {
  if (!standsIn(project, target, dev))
    return (await buildCore(project, surface, [target], dev))[0]!;
  const out = archiveOf(project, target, true);
  const source = join(dirname(out), "standin.c");
  const object = join(dirname(out), target === "windows" ? "standin.obj" : "standin.o");
  write(source, standInFile(project.name));
  const include = writeHeader(project);
  rmSync(out, { force: true });
  for (const command of standInCommands(target, include, source, object, out)) {
    const { code, output } = await run(command);
    if (code !== 0) fail(`building the stand-in core failed:\n${output}`, "link");
  }
  return out;
}

/** Compiling the stand-in's source, then archiving it, with the target's own tools. */
function standInCommands(
  target: Target,
  include: string,
  source: string,
  object: string,
  out: string,
): string[][] {
  const compile = ["-c", source, "-I", include, "-o", object];
  if (target === "windows")
    return [
      [msvc("cl"), "/nologo", "/c", `/I${include}`, `/Fo:${object}`, source],
      [msvc("lib"), "/nologo", `/OUT:${out}`, object],
    ];
  if (target === "android")
    return [
      [ndkTool("clang"), "--target=aarch64-linux-android26", "-fPIC", ...compile],
      [ndkTool("llvm-ar"), "rcs", out, object],
    ];
  if (target === "linux")
    return [
      ["cc", "-fPIC", ...compile],
      ["ar", "rcs", out, object],
    ];
  const [sdk, triple] = appleTargets[target];
  return [
    ["xcrun", "--sdk", sdk, "clang", "-target", triple, ...compile],
    ["xcrun", "--sdk", sdk, "ar", "rcs", out, object],
  ];
}
