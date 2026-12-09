import { join } from "node:path";

import type { Project } from "./project.ts";

export const allTargets = ["macos", "ios", "ios-simulator", "android", "windows", "linux"] as const;

export type Target = (typeof allTargets)[number];

/** The target this system builds for itself. */
export const hostTarget: Target =
  process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "macos";

/** The architecture a Windows core is built for: TSCORE_WINDOWS_ARCH, which the C# build sets from the app's, else a
 * Developer Command Prompt's, else Node's on Windows. x64 Node, emulated on ARM64 Windows, needs it set. */
const windowsArchAsked =
  process.env.TSCORE_WINDOWS_ARCH ||
  process.env.VSCMD_ARG_TGT_ARCH ||
  (process.platform === "win32" ? process.arch : "x64");
export const windowsArch = windowsArchAsked.toLowerCase() === "arm64" ? "arm64" : "x64";

/** The SDK and triple a debug app's core is built for. */
export const appleTargets = {
  macos: ["macosx", "arm64-apple-macos14.0"],
  "ios-simulator": ["iphonesimulator", "arm64-apple-ios17.0-simulator"],
  ios: ["iphoneos", "arm64-apple-ios17.0"],
} as const;

export function archiveOf(project: Project, target: Target, dev: boolean): string {
  return join(
    project.root,
    ".tscore",
    `${target}${target === "windows" && windowsArch === "arm64" ? "-arm64" : ""}-${dev ? "dev" : "release"}`,
    target === "windows" ? `${project.name}.lib` : `lib${project.name}.a`,
  );
}
