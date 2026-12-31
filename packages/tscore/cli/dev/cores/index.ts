// tscore dev's cores: bundles the core with rolldown and runs one for each debug app, in Node. An app connects, sends one
// line saying what it is, and then both sides write JSON lines, a blank line ending each of the core's turns. One
// connection is one core: to reload, the server closes it, and the app connects again to a core that's already running.
// On a thread of its own, so a check on the main one never holds up an app.
import { globSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";

import { checkApi } from "./api.ts";
import { bundle } from "./bundle.ts";
import { prepare } from "./core.ts";
import type { ToCores } from "./messages.ts";
import { startSync } from "./pair.ts";
import { serve } from "./server.ts";
import { cores, intoOf, stage } from "./state.ts";

for (const file of globSync("core-*.mjs*", { cwd: stage })) rmSync(join(stage, file));
prepare();
parentPort!.on("message", heard);
serve();

function heard(message: ToCores) {
  if (message.type === "bundle") bundle(message.id, message.started);
  else if (message.type === "swap") swap(message);
  else if (message.type === "built")
    cores.swaps = cores.swaps.filter((each) => each.into !== message.into);
  else if (message.type === "sync") startSync();
  else {
    cores.api = message.parts;
    cores.budgets = message.budgets;
    cores.ports = message.ports;
    for (const connection of cores.connections) checkApi(connection);
  }
}

function swap(message: Extract<ToCores, { type: "swap" }>) {
  const { into, all } = message;
  if (all) cores.swaps = cores.swaps.filter((each) => each.into !== into);
  cores.swaps.push({ ...message, made: new Set() });
  for (const each of cores.connections)
    if (intoOf(each.app) === into) each.swap(cores.swaps.at(-1)!);
}
