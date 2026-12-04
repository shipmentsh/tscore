// The debug app on an Android device, reached through adb.
import { basename } from "node:path";

import { adbOn, androidDevices } from "../android/adb.ts";
import type { Project } from "../build/project.ts";
import type { Reply } from "../dev/cores/messages.ts";
import { fail } from "../errors.ts";
import { run } from "../tools.ts";
import { exchange } from "./exchange.ts";

/** The device the app runs on, and a local port forwarded to its control socket. */
export async function appOnAndroid(name: string) {
  const device = await deviceWith(name);
  const { code, output, stdout } = await run([
    ...adbOn(device),
    "forward",
    "tcp:0",
    `localabstract:tscore-${name}`,
  ]);
  if (code !== 0) fail(`adb couldn't reach the app: ${output}`, "app");
  return { device, port: Number(stdout.trim()) };
}

/**
 * Loads a dev core into the debug app on the Android device adb sees: copies it into the app's files with run-as and
 * asks the app to load it. Returns false, loading nothing, when the app was built against another API.
 */
export async function reloadAndroid(
  project: Project,
  library: string,
  api: string,
): Promise<boolean> {
  const { device, port } = await appOnAndroid(project.name);
  const ask = async (request: object) => {
    const reply = JSON.parse(await exchange(port, `${JSON.stringify(request)}\n`)) as Reply;
    if (!reply.ok) fail(`the app couldn't reload: ${reply.message}`, "app");
    return reply.value ?? "null";
  };
  const app = JSON.parse(await ask({ info: true })) as { packageName: string; api: string };
  if (app.api !== api) return false;
  // adb exec-in can return before the device has written all of stdin, so the copy goes through push, which waits.
  const file = basename(library);
  const staged = `/data/local/tmp/${file}`;
  await adbRun(device, ["push", library, staged]);
  await adbRun(device, [
    "shell",
    "run-as",
    app.packageName,
    "sh",
    "-c",
    `'mkdir -p files/tscore-reload && cd files/tscore-reload && rm -f *.so && cp ${staged} .'`,
  ]);
  await adbRun(device, ["shell", "rm", "-f", staged]);
  await ask({ reload: file });
  return true;
}

/** The device the app runs on, when there are more. */
async function deviceWith(name: string): Promise<string | undefined> {
  const devices = await androidDevices();
  for (const device of devices.slice(1)) {
    const { stdout } = await run([...adbOn(device), "shell", "cat", "/proc/net/unix"]);
    if (stdout.includes(`@tscore-${name}\n`)) return device;
  }
  return devices[0];
}

async function adbRun(device: string | undefined, args: string[]): Promise<void> {
  const { code, output } = await run([...adbOn(device), ...args]);
  if (code !== 0) fail(`adb ${args[0]} failed: ${output}`, "app");
}
