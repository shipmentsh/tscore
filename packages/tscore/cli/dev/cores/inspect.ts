import { createServer } from "node:net";

import type { App } from "./messages.ts";
import { label, print } from "./state.ts";

/** Each app's debugger port, and the ports given out, taken before the check that they're free so two apps can't share one. */
const inspecting = new Map<string, Promise<number>>();
const taken = new Set<number>();

/** The app's debugger port, which its next cores keep: 9229, as Node's own, or the next that's free. */
export function inspectPort(app: App): Promise<number> {
  let port = inspecting.get(app.id);
  if (!port) inspecting.set(app.id, (port = freePort(app)));
  return port;
}

async function freePort(app: App): Promise<number> {
  let port = 9229;
  for (; ; port += 1) {
    if (taken.has(port)) continue;
    taken.add(port);
    if (await isFree(port)) break;
    taken.delete(port);
  }
  print(
    `${label(app)}'s core can be debugged on port ${port}: attach your editor, or open chrome://inspect`,
  );
  return port;
}

/** Lets an app that's gone give up its port. */
export function forgetPort(app: App) {
  void inspecting.get(app.id)?.then((port) => taken.delete(port));
  inspecting.delete(app.id);
}

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer().once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
