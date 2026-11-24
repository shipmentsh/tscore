// tscore state and tscore call: one JSON line to a running debug app's core, one JSON line back.
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { basename, join } from "node:path";

import {
  androidSdk,
  fail,
  hash,
  reloadFolder,
  run,
  runningDev,
  ToolError,
  which,
  type Project,
} from "./build.ts";

type Reply = { ok: boolean; value?: string; code?: string; message?: string };

/** Calls the core of the running debug app: in tscore dev when that runs it, else in the app itself, on the Mac or a
 * simulator, or with android on a device adb sees. Returns its JSON. */
export async function callApp(
  project: Project,
  call: string,
  args: string,
  model: number,
  android: boolean,
): Promise<string> {
  const line = `${JSON.stringify({ call, args, model })}\n`;
  const dev = runningDev(project);
  const text = dev
    ? await exchange(dev.port, `${JSON.stringify({ ask: { call, args, model, android } })}\n`)
    : await callInApp(project, line, android);
  const reply = JSON.parse(text) as Reply;
  if (!reply.ok) fail(`${call} failed as ${reply.code}: ${reply.message}`, "app");
  return reply.value ?? "null";
}

async function callInApp(project: Project, line: string, android: boolean): Promise<string> {
  if (android) return exchange(await forward(project.name, await deviceWith(project.name)), line);
  const [port, written] = localPorts(project);
  return exchange(port, line).catch((error) =>
    written && written !== port ? exchange(written, line) : Promise.reject(error),
  );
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
  const device = await deviceWith(project.name);
  const port = await forward(project.name, device);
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
    `'mkdir -p files/tscore/reload && cd files/tscore/reload && rm -f *.so && cp ${staged} .'`,
  ]);
  await adbRun(device, ["shell", "rm", "-f", staged]);
  await ask({ reload: file });
  return true;
}

/** The port the core's name gives, as every host picks it, then the one a Mac app wrote down when that port was taken. */
function localPorts(project: Project): [number, number?] {
  const file = join(reloadFolder(project), "control");
  const written = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  return [47000 + (hash(project.name) % 2000), written > 0 ? written : undefined];
}

/** The Android devices and emulators adb has, or the one ANDROID_SERIAL names. */
export async function androidDevices(): Promise<string[]> {
  const all = devicesIn((await run([adb(), "devices"])).stdout);
  const chosen = process.env.ANDROID_SERIAL;
  return chosen ? all.filter((device) => device === chosen) : all;
}

export const devicesIn = (list: string) =>
  [...list.matchAll(/^(\S+)\tdevice$/gm)].map(([, name]) => name!);

export const adbOn = (device: string | undefined) => [adb(), ...(device ? ["-s", device] : [])];

/** The device the app runs on, when there are more. */
async function deviceWith(name: string): Promise<string | undefined> {
  const devices = await androidDevices();
  for (const device of devices.slice(1)) {
    const { stdout } = await run([...adbOn(device), "shell", "cat", "/proc/net/unix"]);
    if (stdout.includes(`@tscore-${name}\n`)) return device;
  }
  return devices[0];
}

/** Forwards a local port to the app's control socket on an Android device. */
async function forward(name: string, device: string | undefined): Promise<number> {
  const { code, output, stdout } = await run([
    ...adbOn(device),
    "forward",
    "tcp:0",
    `localabstract:tscore-${name}`,
  ]);
  if (code !== 0) fail(`adb couldn't reach the app: ${output}`, "app");
  return Number(stdout.trim());
}

async function adbRun(device: string | undefined, args: string[]): Promise<void> {
  const { code, output } = await run([...adbOn(device), ...args]);
  if (code !== 0) fail(`adb ${args[0]} failed: ${output}`, "app");
}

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

/** Sends one line and reads the app's one-line answer. */
function exchange(port: number, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    function answered() {
      const received = Buffer.concat(chunks).toString("utf8");
      const end = received.indexOf("\n");
      if (end >= 0) resolve(received.slice(0, end));
      else
        reject(
          new ToolError(
            "the app closed the connection without answering; is it still running?",
            "app",
          ),
        );
    }
    const socket = connect({ host: "127.0.0.1", port }, () => void socket.write(line));
    socket.setTimeout(15000, () =>
      socket.destroy(
        new ToolError("the app hasn't answered in 15 s; is it in the background?", "app"),
      ),
    );
    socket.on("data", (data) => void chunks.push(data));
    socket.on("close", answered);
    socket.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ECONNREFUSED"
          ? new ToolError(
              `no debug app answers on port ${port}: start it on the Mac or a simulator (pass --android for a device), or type {"call":"tscore.state"} into tscore dev --core`,
              "app",
            )
          : error,
      ),
    );
  });
}
