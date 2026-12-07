import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { fail } from "../errors.ts";
import { run } from "../tools.ts";
import { windowsArch, type Target } from "./targets.ts";

/** Where tscore setup builds the pinned, patched scriptc. */
export const installedScriptc = join(homedir(), ".tscore", "scriptc-0.5.1");

/** scriptc's cross-compiling targets; the rest build for the system scriptc runs on. */
export const scriptcTargets: Partial<Record<Target, string>> = {
  ios: "aarch64-apple-ios",
  "ios-simulator": "aarch64-apple-ios-simulator",
  android: "aarch64-linux-android",
  // scriptc runs on x64 Windows only, emulated on ARM64 Windows.
  ...(windowsArch === "arm64" && { windows: "aarch64-pc-windows-msvc" }),
};

/** The runtime pack scriptc links into each target's core. */
export const runtimes: Record<Target, string> = {
  macos: "darwin-arm64",
  ios: "ios-arm64",
  "ios-simulator": "ios-simulator-arm64",
  android: "android-arm64",
  windows: `win32-${windowsArch}-msvc`,
  linux: `linux-${process.arch}-gnu`,
};

/** Runs the pinned, patched scriptc in the stage, with its Zig, cross-compiling when crossTarget is set. */
export function scriptc(args: string[], cwd: string, crossTarget?: string, signal?: AbortSignal) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", join(scriptcHome(), "zig")]
      .filter(Boolean)
      .join(delimiter),
    SCRIPTC_TARGET: crossTarget,
  };
  if (!crossTarget) delete env.SCRIPTC_TARGET;
  env.SCRIPTC_CACHE_DIR ??= join(scriptcCache(), "build");
  env.SCRIPTC_STATE_DIR ??= join(scriptcCache(), "compiler");
  return run([...scriptcCommand(), ...args], { cwd, env, signal });
}

/** TSCORE_SCRIPTC's build (scriptc's dist/main.js), else the one tscore setup made. */
export function scriptcHome(): string {
  return process.env.TSCORE_SCRIPTC
    ? resolve(process.env.TSCORE_SCRIPTC, "../../../../..")
    : installedScriptc;
}

/** scriptc's caches: in ~/.tscore/cache, which CI can keep between builds, and which setup empties when the patches
 * change, as scriptc keys them on its own version and not on our patches; for TSCORE_SCRIPTC's build, beside it. */
export const scriptcCache = () =>
  process.env.TSCORE_SCRIPTC ? join(scriptcHome(), "cache") : join(dirname(installedScriptc), "cache");

/** Where the runtime packs are: beside the native compiler, as a prebuilt scriptc has them, else in the source tree. */
export function runtimePacks() {
  const native = join(scriptcHome(), "native", "lib");
  return existsSync(native) ? native : join(scriptcHome(), "src", "packages");
}

export const runtimePack = (target: Target) =>
  join(runtimePacks(), `runtime-${runtimes[target]}`, "artifacts");

/** TSCORE_SCRIPTC's build under node, else what tscore setup built: its native compiler, which compiles about twice as
 * fast, or scriptc under node where that didn't build. */
function scriptcCommand(): string[] {
  if (process.env.TSCORE_SCRIPTC) return [process.execPath, process.env.TSCORE_SCRIPTC];
  const native = join(installedScriptc, "native", "bin", "scriptc");
  if (existsSync(native)) return [native];
  const cli = join(installedScriptc, "src", "packages", "cli", "dist", "main.js");
  if (existsSync(cli)) return [process.execPath, cli];
  fail(
    `no scriptc in ${installedScriptc}: run tscore setup once, which downloads it, or builds it in 35 to 40 minutes where there's no prebuilt one for this system`,
    "setup",
  );
}

/** Whether the native compiler is there. tscore dev runs a core without it. */
export function hasScriptc(): boolean {
  return process.env.TSCORE_SCRIPTC !== undefined || existsSync(join(installedScriptc, "built"));
}
