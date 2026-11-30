import { createServer } from "node:net";

import type { App } from "./messages.ts";
import { label, print } from "./state.ts";

/** Each app's debugger port. */
const inspecting = new Map<string, number>();

/** The app's debugger port, which its next cores keep: 9229, as Node's own, or the next that's free. */
export async function inspectPort(app: App): Promise<number> {
  const known = inspecting.get(app.id);
  if (known) return known;
  let port = 9229;
  while ([...inspecting.values()].includes(port) || !(await isFree(port))) port += 1;
  inspecting.set(app.id, port);
  print(
    `${label(app)}'s core can be debugged on port ${port}: attach your editor, or open chrome://inspect`,
  );
  return port;
}

/** Lets an app that's gone give up its port. */
export const forgetPort = (app: App) => inspecting.delete(app.id);

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer().once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
