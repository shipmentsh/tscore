import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { BuildError, fail } from "../errors.ts";
import { posix } from "../files.ts";
import type { Problem } from "../surface/problems.ts";
import { writeAcknowledgements } from "./acknowledgements.ts";
import { explain } from "./explain.ts";
import type { Project } from "./project.ts";
import { ensureScriptc, runtimePack, scriptc, scriptcTargets } from "./scriptc.ts";
import { hostTarget, type Target } from "./targets.ts";

/** What scriptc's --print=diagnostics writes. */
type Envelope = {
  success: boolean;
  diagnostics: {
    severity: string;
    code: string;
    file: string;
    line: number;
    column: number;
    message: string;
    hint?: string;
  }[];
};

/** Compiles the staged core into out. Its errors point at the core's own files, each with scriptc's hint as its fix. */
export async function compile(
  project: Project,
  stageDir: string,
  target: Target,
  out: string,
  signal?: AbortSignal,
): Promise<{ archive: string; warnings: Problem[] }> {
  const crossTarget = scriptcTargets[target];
  await ensureScriptc(target);
  canCompile(target, crossTarget);
  clearStopped(dirname(out));
  const { output, stdout } = await scriptc(
    [
      "build",
      "--lib",
      "--print=diagnostics",
      "--profile",
      join(stageDir, "profile.json"),
      "-o",
      out,
    ],
    stageDir,
    crossTarget,
    signal,
  );
  const atRoot = (text: string) =>
    text.replaceAll(stageDir, project.root).replaceAll(posix(stageDir), posix(project.root));
  const failed = () =>
    fail(atRoot(output) || `scriptc failed for ${target} without saying why`, "scriptc");
  const envelope = parseEnvelope(stdout) ?? failed();
  const problems = (severity: string) =>
    envelope.diagnostics
      .filter((diagnostic) => diagnostic.severity === severity)
      .map((diagnostic): Problem => ({
        file: atRoot(diagnostic.file),
        line: diagnostic.line,
        column: diagnostic.column,
        id: diagnostic.code,
        message: atRoot(diagnostic.message),
        ...(diagnostic.hint ? { fix: atRoot(diagnostic.hint) } : {}),
      }));
  if (!envelope.success) {
    const errors = problems("error");
    if (errors.length === 0) failed();
    throw new BuildError(await explain(project, errors, stageDir, atRoot, signal));
  }
  writeAcknowledgements(project, dirname(out), target);
  return { archive: out, warnings: problems("warning") };
}

function canCompile(target: Target, crossTarget: string | undefined) {
  if (!crossTarget && target !== hostTarget)
    fail(
      `a core for ${target} builds on ${target} itself: scriptc cross-compiles only to iOS, Android and ARM64 Windows`,
      "target",
    );
  if (target === "android" && !existsSync(runtimePack(target)))
    fail(
      "scriptc was built without Android, as there was no Android NDK: install one with Android Studio's SDK Manager, then run tscore setup again",
      "setup",
    );
  if (target === "windows" && crossTarget && !existsSync(runtimePack(target)))
    fail(
      "scriptc was built without ARM64 Windows, as Visual Studio had no ARM64 build tools: add MSVC's ARM64 build tools in the Visual Studio Installer, then run tscore setup again",
      "setup",
    );
}

/** Removes what a stopped build left beside its archive. */
function clearStopped(dir: string) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir))
    if (name.startsWith(".scriptc-")) rmSync(join(dir, name), { recursive: true, force: true });
}

/** The JSON scriptc writes, or nothing when it stopped before writing it. */
function parseEnvelope(stdout: string): Envelope | undefined {
  try {
    return JSON.parse(stdout) as Envelope;
  } catch {}
}
