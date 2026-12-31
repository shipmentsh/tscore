// An app that connected: runs a core for it, passes their lines between them, and sends it the swaps it hasn't made.
import type { Socket } from "node:net";

import { reloadFolder } from "../reach.ts";
import { changedIn, outdated } from "./api.ts";
import { prepare, startCore, toCore } from "./core.ts";
import { forgetPort, inspectPort } from "./inspect.ts";
import type { App } from "./messages.ts";
import { firstConnected, joined } from "./pair.ts";
import {
  cores,
  intoOf,
  label,
  print,
  start,
  tell,
  type Connection,
  type Core,
  type Swapping,
} from "./state.ts";

/** Runs a core for an app that connected, or waits for one that starts. In synced dev, an Android app shares a core instead. */
export async function attach(app: App, socket: Socket) {
  const refuse = (why: string) => socket.end(`${JSON.stringify({ refused: why })}\n`);
  if (app.folder !== reloadFolder(start)) return refuse(`this is tscore dev for ${start.root}`);
  const changed = changedIn(app);
  if (changed.length > 0) {
    outdated(app, changed);
    return refuse(`the core's API changed (${changed.join(", ")}): build the app again`);
  }
  if (cores.good && joined(app, socket, () => void attachAlone(app, socket))) return;
  await attachAlone(app, socket);
}

async function attachAlone(app: App, socket: Socket) {
  const { good } = cores;
  if (!good) return void cores.early.push({ app, socket });
  const core =
    cores.spares.pop() ?? (await startCore(good.bundle, good.build).catch(() => undefined));
  if (!core) return socket.destroy();
  if (socket.destroyed) return void core.worker.terminate();
  connect(app, socket, core);
}

/** The app and its core, joined: the swaps and lines the core sent before go first. */
function connect(app: App, socket: Socket, core: Core) {
  /** The swaps sent to the app, which it hasn't said it made. */
  const swapping: Swapping[] = [];
  function swap(made: Swapping) {
    swapping.push(made);
    socket.write(`${made.line}\n\n`);
  }
  const connection: Connection = { app, socket, core, outdated: false, swap };
  cores.connections.add(connection);

  const write = (lines: string[]) => socket.write(`${lines.join("\n")}\n\n`);
  socket.write('{"attached":true}\n');
  for (const each of cores.swaps)
    if (each.into === intoOf(app) && !each.made.has(app.id)) swap(each);
  if (core.early && core.early.length > 0) write(core.early);
  core.early = undefined;
  if (start.inspect) void inspectPort(app).then((inspect) => core.worker.postMessage({ inspect }));
  core.stopped = stopped(app, socket, core);
  let shown = false;
  function toApp(lines: string[]) {
    write(lines);
    if (!shown) show(app);
    shown = true;
  }
  core.toApp = toApp;
  let partial = "";
  function read(data: string) {
    const lines = (partial + data).split("\n");
    partial = lines.pop()!;
    const kept = lines.filter((line) => !swapped(app, line, swapping));
    for (const line of kept) connection.heard?.(line);
    toCore(core, kept);
  }
  socket.on("data", read).resume();
  socket.on("close", () => closed(connection));
  firstConnected(connection);
  prepare();
  if (!cores.reloading.has(app.id)) {
    print(`Running the core for ${label(app)}`);
    tell({ type: "connected", app });
  }
}

/** What happens when the app's core stops. One that stops twice in one build would keep stopping, so it waits for the next. */
function stopped(app: App, socket: Socket, core: Core) {
  return (code: string, why: string) => {
    core.stopped = undefined;
    for (const reply of core.asked.values()) reply({ ok: false, code, message: why });
    core.asked.clear();
    const again = cores.stoppedOnce.has(app.id);
    cores.stoppedOnce.add(app.id);
    print(
      `The core for ${label(app)} stopped: ${why}. ${again ? "Saving starts it again." : "Starting it again."}`,
    );
    if (!again) socket.destroy();
  };
}

function closed(connection: Connection) {
  const { app, core } = connection;
  cores.connections.delete(connection);
  // The app sharing the core connects again, to the next one.
  core.partner?.socket.destroy();
  clearTimeout(core.stuck);
  core.stopped = undefined;
  for (const reply of core.asked.values())
    reply({ ok: false, code: "reload", message: "the core reloaded during this call" });
  void core.worker.terminate();
  // A reload closes it too, and the app is back at once.
  setTimeout(() => {
    if ([...cores.connections].some((other) => other.app.id === app.id)) return;
    forgetPort(app);
    tell({ type: "gone", app });
  }, 1500);
}

/** Takes an app's word that it made the oldest swap it was sent. */
export function swapped(app: App, line: string, swapping: Swapping[]): boolean {
  if (!line.startsWith('{"swapped"')) return false;
  const made = swapping.shift();
  if (!made) return true;
  if (!made.all) cores.swaps = cores.swaps.filter((each) => each !== made);
  const reopened = made.made.size > 0;
  made.made.add(app.id);
  const { swapped: failure, threw } = JSON.parse(line) as { swapped: string; threw?: string };
  if (failure !== "") {
    print(`${label(app)} couldn't load the change: ${failure}`);
    tell({ type: "swapFailed", app });
  } else if (threw) print(`The change on ${label(app)} threw: ${threw}`);
  else if (!reopened)
    print(`Swapped on ${label(app)} in ${Math.round(Date.now() - made.started)} ms`);
  return true;
}

/** A reload is done when the new core has answered the app's first lines. */
export function show(app: App) {
  const started = cores.reloading.get(app.id);
  if (started === undefined) return;
  cores.reloading.delete(app.id);
  print(
    `Reloaded ${label(app)} in ${Math.round(performance.timeOrigin + performance.now() - started)} ms`,
  );
}
