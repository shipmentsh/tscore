import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { fail } from "../errors.ts";

/** The Android SDK: ANDROID_HOME, ANDROID_SDK_ROOT, or where Android Studio puts it on this system. */
export function androidSdk(): string {
  const fallback =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Android", "sdk")
      : process.platform === "win32"
        ? join(process.env.LOCALAPPDATA ?? homedir(), "Android", "Sdk")
        : join(homedir(), "Android", "Sdk");
  return process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? fallback;
}

/** The Android NDK: ANDROID_NDK_ROOT, or the newest one in the SDK. */
export function androidNdk(): string | undefined {
  if (process.env.ANDROID_NDK_ROOT) return process.env.ANDROID_NDK_ROOT;
  const folder = join(androidSdk(), "ndk");
  const newest = existsSync(folder)
    ? readdirSync(folder)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1)
    : undefined;
  return newest && join(folder, newest);
}

export function ndkTool(name: "clang" | "llvm-ar"): string {
  const windows = process.platform === "win32";
  const ndk =
    androidNdk() ??
    fail(
      `no Android NDK in ${join(androidSdk(), "ndk")}: install one with Android Studio's SDK Manager, or set ANDROID_NDK_ROOT`,
      "link",
    );
  const prebuilt = `${windows ? "windows" : process.platform}-x86_64`;
  return join(
    ndk,
    "toolchains",
    "llvm",
    "prebuilt",
    prebuilt,
    "bin",
    windows ? `${name}.exe` : name,
  );
}
