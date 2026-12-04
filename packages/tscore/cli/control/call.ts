import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Project } from "../build/project.ts";
import type { Reply } from "../dev/cores/messages.ts";
import { controlPort, reloadFolder, runningDev } from "../dev/reach.ts";
import { fail } from "../errors.ts";
import { appOnAndroid } from "./android.ts";
import { exchange } from "./exchange.ts";
import { controlToken } from "./token.ts";

/** Calls the core of the running debug app: in tscore dev when that runs it, else in the app itself, on the Mac or a
 * simulator, or with android on a device adb sees. Returns its JSON. */
export async function callApp(
  project: Project,
  call: string,
  args: string,
  model: number,
  android: boolean,
): Promise<string> {
  const token = controlToken(project);
  const line = `${JSON.stringify({ call, args, model, token })}\n`;
  const dev = runningDev(project);
  const text = dev
    ? await exchange(
        dev.port,
        `${JSON.stringify({ ask: { call, args, model, android, token } })}\n`,
      )
    : await callInApp(project, line, android);
  const reply = JSON.parse(text) as Reply;
  if (!reply.ok) fail(`${call} failed as ${reply.code}: ${reply.message}`, "app");
  return reply.value ?? "null";
}

async function callInApp(project: Project, line: string, android: boolean): Promise<string> {
  if (android) return exchange((await appOnAndroid(project.name)).port, line);
  const [port, written] = localPorts(project);
  return exchange(port, line).catch((error) =>
    written && written !== port ? exchange(written, line) : Promise.reject(error),
  );
}

/** The port the core's name gives, as every host picks it, then the one a Mac app wrote down when that port was taken. */
function localPorts(project: Project): [number, number?] {
  const file = join(reloadFolder(project), "control");
  const written = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  return [controlPort(project.name), written > 0 ? written : undefined];
}
