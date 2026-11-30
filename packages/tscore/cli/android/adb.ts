import { join } from "node:path";

import { fail } from "../errors.ts";
import { run, which } from "../tools.ts";
import { androidSdk } from "./sdk.ts";

export function adb(): string {
  const tools = join(androidSdk(), "platform-tools");
  return (
    which("adb") ??
    which("adb", tools) ??
    fail(
      `no adb on PATH or in ${tools}: install the Android SDK's platform tools, or set ANDROID_HOME`,
      "app",
    )
  );
}

export const adbOn = (device: string | undefined) => [adb(), ...(device ? ["-s", device] : [])];

/** The Android devices and emulators adb has, or the one ANDROID_SERIAL names. */
export async function androidDevices(): Promise<string[]> {
  const all = devicesIn((await run([adb(), "devices"])).stdout);
  const chosen = process.env.ANDROID_SERIAL;
  return chosen ? all.filter((device) => device === chosen) : all;
}

export const devicesIn = (list: string) =>
  [...list.matchAll(/^(\S+)\tdevice$/gm)].map(([, name]) => name!);
