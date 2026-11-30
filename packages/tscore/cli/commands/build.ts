import { statSync } from "node:fs";

import { json, type Values } from "../args.ts";
import { buildAppCore, standsIn } from "../build/app-core.ts";
import { linkAndroid } from "../build/link/android.ts";
import { linkWindows } from "../build/link/windows.ts";
import { loadProject, type Project } from "../build/project.ts";
import { allTargets, hostTarget, type Target } from "../build/targets.ts";
import { fail } from "../errors.ts";
import { writeApis } from "./apis.ts";
import { checked } from "./checked.ts";

/** tscore build: the core for a target, with the APIs and the library the flags ask for. */
export async function build(values: Values, [entry]: string[]) {
  const dev = !values.release;
  const project = loadProject(process.cwd(), entry);
  const target = (values.target ?? hostTarget) as Target;
  const surface = checked(project, standsIn(project, target, dev));
  checkFlags(values, target);
  writeApis(project, surface, values, dev);
  const archive = await buildAppCore(project, surface, target, dev);
  const out = await link(project, archive, values, dev);
  const bytes = statSync(out).size;
  if (json) return console.log(JSON.stringify({ ok: true, target, out, bytes }));
  console.error(
    `${project.name}: ${(bytes / 1024).toFixed(0)} KB ${values.jni || values.dll ? "library" : "archive"} for ${target}${dev ? " (dev)" : ""}`,
  );
  console.log(out);
}

function checkFlags(values: Values, target: Target) {
  if (!allTargets.includes(target))
    fail(`--target is ${allTargets.join(", ")}, not ${target}`, "usage");
  if ((values.kotlin || values.jni) && !values.package)
    fail("--kotlin and --jni need --package, the Kotlin package for the API", "usage");
  if (values.jni && target !== "android") fail("--jni is for --target android", "usage");
  if (values.csharp && !values.namespace)
    fail("--csharp needs --namespace, the C# namespace for the API", "usage");
  if (values.dll && target !== "windows") fail("--dll is for --target windows", "usage");
}

/** The library --jni or --dll asks for, linked from the archive, or the archive itself. */
function link(project: Project, archive: string, values: Values, dev: boolean) {
  if (values.jni) return linkAndroid(project, archive, values.jni, values.package!, dev);
  if (values.dll) return linkWindows(project, archive, values.dll, dev);
  return archive;
}
