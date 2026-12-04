import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { ndkTool } from "../../android/sdk.ts";
import { fail } from "../../errors.ts";
import { write } from "../../files.ts";
import { jniFile, jniReloadFile } from "../../generate/turns.ts";
import { run } from "../../tools.ts";
import { writeHeader } from "../header.ts";
import type { Project } from "../project.ts";

/** Links the Android archive and its JNI file into jniDir/arm64-v8a/lib<name>.so with the NDK's clang, in 16 KB pages. */
export function linkAndroid(
  project: Project,
  archive: string,
  jniDir: string,
  kotlinPackage: string,
  dev: boolean,
): Promise<string> {
  const source = jniFile(project.name, kotlinPackage, project.className);
  const out = join(jniDir, "arm64-v8a", `lib${project.name}.so`);
  return linkShared(project, archive, `${project.name}_jni.c`, source, out, dev);
}

/** Links a dev archive into a fresh .so in .tscore/reload-android, for tscore dev to load into the running app. */
export function linkAndroidReload(project: Project, archive: string): Promise<string> {
  const dir = join(project.root, ".tscore", "reload-android");
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir).filter((file) => file.endsWith(".so")))
    rmSync(join(dir, old), { force: true });
  const out = join(dir, `lib${project.name}-${Date.now()}.so`);
  return linkShared(
    project,
    archive,
    `${project.name}_reload.c`,
    jniReloadFile(project.name),
    out,
    true,
  );
}

async function linkShared(
  project: Project,
  archive: string,
  sourceName: string,
  sourceText: string,
  out: string,
  dev: boolean,
): Promise<string> {
  const include = writeHeader(project);
  const source = join(project.root, ".tscore", "jni", sourceName);
  write(source, sourceText);
  mkdirSync(dirname(out), { recursive: true });
  const flags = dev ? ["-g", "-O0"] : ["-O2", "-Wl,--gc-sections", "-Wl,-s"];
  const { code, output } = await run([
    ndkTool("clang"),
    "--target=aarch64-linux-android26",
    "-shared",
    "-fPIC",
    ...flags,
    "-I",
    include,
    source,
    archive,
    "-o",
    out,
    "-llog",
    "-lm",
    "-ldl",
    "-Wl,-z,max-page-size=16384",
    "-Wl,--no-undefined",
  ]);
  if (code !== 0) fail(`linking ${basename(out)} failed:\n${output}`, "link");
  return out;
}
