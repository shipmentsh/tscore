import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { androidNdk } from "../android/sdk.ts";
import { fail } from "../errors.ts";
import { run, which } from "../tools.ts";
import { windowsArch, type Target } from "./targets.ts";

/** Where tscore setup builds the pinned, patched scriptc. */
export const installedScriptc = join(homedir(), ".tscore", "scriptc-0.5.2");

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

/** setup.sh and the patches, which tscore carries. */
const scriptcFolder = join(import.meta.dirname, "..", "..", "scriptc");

let patched: string | undefined;
/** What setup writes first in `built` for this tscore: the tag, and the sha256 of the patches in order. */
function wantedBuild() {
  if (patched) return patched;
  const version = /^VERSION=(\S+)$/m.exec(readFileSync(join(scriptcFolder, "setup.sh"), "utf8"))?.[1];
  const hash = createHash("sha256");
  const folder = join(scriptcFolder, "patches");
  for (const name of readdirSync(folder).filter((name) => name.endsWith(".patch")).sort())
    hash.update(readFileSync(join(folder, name)));
  return (patched = `${version} ${hash.digest("hex")}`);
}

/** Whether the installed scriptc is the one this tscore's patches make, with the pack the target needs. */
function scriptcCurrent(target?: Target): boolean {
  if (process.env.TSCORE_SCRIPTC) return true;
  const file = join(installedScriptc, "built");
  if (!existsSync(file)) return false;
  const [version, sha, ...extras] = readFileSync(file, "utf8").trim().split(" ");
  const extra = target === "android" ? "android" : target === "windows" && scriptcTargets.windows ? "arm64" : undefined;
  return `${version} ${sha}` === wantedBuild() && (!extra || extras.includes(extra));
}

let settingUp: Promise<void> | undefined;
/**
 * Before a compile: where scriptc is missing or older than this tscore's patches, gets the prebuilt one, as tscore
 * setup does. Where there's none for this system it stops, since building one takes 35 to 40 minutes. A setup that
 * failed isn't tried again in this process, unless tscore setup has run since.
 */
export async function ensureScriptc(target?: Target) {
  if (scriptcCurrent(target)) return;
  settingUp ??= setUpScriptc({ prebuiltOnly: true }).then(() => {
    settingUp = undefined;
  });
  await settingUp;
}

/** Runs setup.sh into ~/.tscore, with the optional packs this machine can build; prebuiltOnly stops short of a build from source. */
export function setUpScriptc({ prebuiltOnly = false } = {}): Promise<void> {
  const sh =
    which("sh") ?? fail("tscore setup needs sh: on Windows, run it from Git Bash", "setup");
  if (prebuiltOnly) console.error(`Getting scriptc ${wantedBuild().split(" ")[0]} for this version of tscore`);
  const child = spawn(sh, [join(scriptcFolder, "setup.sh"), installedScriptc], {
    // A build's own output, such as --json's, stays on stdout alone.
    stdio: prebuiltOnly ? ["ignore", 2, 2] : "inherit",
    env: {
      ...process.env,
      ANDROID_NDK_ROOT: androidNdk(),
      TSCORE_WINDOWS_ARM64: windowsArm64() ? "1" : undefined,
      ...(prebuiltOnly && { TSCORE_SCRIPTC_PREBUILT_ONLY: "1" }),
    },
  });
  return new Promise((done, failed) => {
    child.on("error", failed);
    child.on("close", (code) =>
      code === 0 ? done() : failed(new Error("scriptc isn't set up; the lines above say why")),
    );
  }).catch((error: Error) => fail(error.message, "setup"));
}

/** Whether Visual Studio has its ARM64 build tools, which a source build of the ARM64 Windows runtime pack needs. */
function windowsArm64(): boolean {
  if (process.platform !== "win32") return false;
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  if (!existsSync(vswhere)) return false;
  const tools = "Microsoft.VisualStudio.Component.VC.Tools.ARM64";
  const args = ["-latest", "-products", "*", "-requires", tools, "-property", "installationPath"];
  return spawnSync(vswhere, args, { encoding: "utf8" }).stdout.trim() !== "";
}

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
  const native = join(installedScriptc, "native", "bin", process.platform === "win32" ? "scriptc.exe" : "scriptc");
  if (existsSync(native)) return [native];
  const cli = join(installedScriptc, "src", "packages", "cli", "dist", "main.js");
  if (existsSync(cli)) return [process.execPath, cli];
  fail(
    `no scriptc in ${installedScriptc}: run tscore setup, which builds it in 35 to 40 minutes where there's no prebuilt one for this system`,
    "setup",
  );
}

/** Whether the native compiler is there. tscore dev runs a core without it. */
export function hasScriptc(): boolean {
  return process.env.TSCORE_SCRIPTC !== undefined || existsSync(join(installedScriptc, "built"));
}
