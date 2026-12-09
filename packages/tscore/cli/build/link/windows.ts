import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

import { fail } from "../../errors.ts";
import { write } from "../../files.ts";
import { dllFile } from "../../generate/turns.ts";
import { run, which } from "../../tools.ts";
import { writeHeader } from "../header.ts";
import type { Project } from "../project.ts";
import { scriptcHome } from "../scriptc.ts";
import { windowsArch } from "../targets.ts";

/** The libraries the runtime calls into, as its pack lists them. */
const systemLibraries = ["ws2_32", "bcrypt", "advapi32", "iphlpapi", "crypt32", "ntdll"];

/** Links the Windows archive and its turn file into dllDir/<name>.dll with scriptc's Zig, which built the runtime in
 * the archive: MinGW objects, which MSVC's linker can't read. */
export async function linkWindows(
  project: Project,
  archive: string,
  dllDir: string,
  dev: boolean,
): Promise<string> {
  const include = writeHeader(project);
  const source = join(project.root, ".tscore", "dll", `${project.name}_dll.c`);
  write(source, dllFile(project.name));
  const out = join(dllDir, `${project.name}.dll`);
  mkdirSync(dllDir, { recursive: true });
  const { code, output } = await run([
    ...zigCc(),
    "-shared",
    ...(dev ? ["-g", "-O0"] : ["-O2"]),
    "-I",
    include,
    source,
    archive,
    "-o",
    out,
    ...systemLibraries.map((name) => `-l${name}`),
  ]);
  if (code !== 0) fail(`linking ${basename(out)} failed:\n${output}`, "link");
  return out;
}

/** scriptc's Zig: beside it, as setup and the prebuilt put it, else on PATH. */
export function zig(): string {
  const own = join(scriptcHome(), "zig", process.platform === "win32" ? "zig.exe" : "zig");
  return which("zig", join(scriptcHome(), "zig")) ?? which("zig") ?? fail(`no Zig at ${own}: run tscore setup`, "link");
}

/** Zig's C compiler for the Windows the core is built for. */
export const zigCc = () => [zig(), "cc", "-target", `${windowsArch === "arm64" ? "aarch64" : "x86_64"}-windows-gnu`];
