import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

import { fail } from "../../errors.ts";
import { write } from "../../files.ts";
import { dllFile } from "../../generate/turns.ts";
import { run, which } from "../../tools.ts";
import { writeHeader } from "../header.ts";
import type { Project } from "../project.ts";

/** Links the Windows archive and its turn file into dllDir/<name>.dll with MSVC, from a Developer Command Prompt. */
export async function linkWindows(
  project: Project,
  archive: string,
  dllDir: string,
  dev: boolean,
): Promise<string> {
  const include = writeHeader(project);
  const objects = join(project.root, ".tscore", "dll");
  const source = join(objects, `${project.name}_dll.c`);
  write(source, dllFile(project.name));
  const out = join(dllDir, `${project.name}.dll`);
  mkdirSync(dllDir, { recursive: true });
  const flags = dev ? ["/Zi", "/Od"] : ["/O2"];
  const { code, output } = await run([
    msvc("cl"),
    "/nologo",
    "/LD",
    ...flags,
    `/I${include}`,
    source,
    archive,
    `/Fe:${out}`,
    `/Fo:${objects}\\`,
    "/link",
    "ws2_32.lib",
    "bcrypt.lib",
    "advapi32.lib",
    "ntdll.lib",
  ]);
  if (code !== 0) fail(`linking ${basename(out)} failed:\n${output}`, "link");
  return out;
}

export function msvc(tool: "cl" | "lib"): string {
  return (
    which(tool) ??
    fail(
      `the core's DLL needs MSVC's ${tool}.exe: build from a Developer Command Prompt for Visual Studio`,
      "link",
    )
  );
}
