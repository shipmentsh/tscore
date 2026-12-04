import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { reloadFolder } from "../../dev/reach.ts";
import { fail } from "../../errors.ts";
import type { Surface } from "../../surface/types.ts";
import { run } from "../../tools.ts";
import { apiOf } from "../api-digest.ts";
import type { Project } from "../project.ts";
import { appleTargets } from "../targets.ts";

/** Links a dev archive into a dylib in .tscore/reload and points `current` at it, for the running app to load. */
export async function linkReload(
  project: Project,
  surface: Surface,
  archive: string,
  target: "ios-simulator" | "macos",
): Promise<string> {
  const dir = reloadFolder(project);
  mkdirSync(dir, { recursive: true });
  const dylibs = readdirSync(dir).filter((file) => file.endsWith(".dylib"));
  for (const old of dylibs.sort().slice(0, -4)) rmSync(join(dir, old), { force: true });
  const out = join(dir, `lib${project.name}-${Date.now()}.dylib`);
  const [sdk, triple] = appleTargets[target];
  const { code, output } = await run([
    "xcrun",
    "--sdk",
    sdk,
    "clang",
    "-dynamiclib",
    "-target",
    triple,
    "-Wl,-all_load",
    archive,
    "-lc++",
    "-o",
    out,
  ]);
  if (code !== 0) fail(`linking the reload library failed:\n${output}`, "link");
  // The API first, so a running app built against another API leaves this core alone.
  writeFileSync(join(dir, "current.new"), `${apiOf(surface)}\n${out}`);
  renameSync(join(dir, "current.new"), join(dir, "current"));
  return out;
}
