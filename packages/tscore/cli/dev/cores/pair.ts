// Synced dev: an Android app shares the iPhone or Mac app's core, so both show the same values, and each follows the
// screens the other opens. The first app answers the core's I/O; the Android app's ids are shifted past its own.
import type { Socket } from "node:net";

import { show, swapped } from "./attach.ts";
import { toCore, valueLine, valueParts } from "./core.ts";
import type { App } from "./messages.ts";
import { cores, label, print, tell, type Connection, type Swapping } from "./state.ts";

/** Past any id, model or seq the first app picks itself. */
const shift = 1000000000;
/** How long an Android app waits for the app it shared a core with, as both connect again after a reload. */
const waitFor = 3000;
/** How long after its last screen opens a joining app is taken where the first app is, and how long at most. */
const settle = 300;
const settleAtMost = 1500;

type Message = {
  id?: number;
  op?: string;
  call?: string;
  open?: string;
  input?: string;
  release?: number;
  model?: number;
  seq?: number;
  echo?: number;
  args?: string;
  name?: string;
};

/** The screens each app has open, as model id to name and arguments. */
const screens = new WeakMap<Connection, Map<number, string>>();
/** The app the Android app last shared a core with. */
let firstApp: string | undefined;
const waiting: { app: App; socket: Socket; joined: () => void }[] = [];

/** Joins an Android app to the core it shares, or waits for that core's app. Says whether it took the app. */
export function joined(app: App, socket: Socket, attachAlone: () => void): boolean {
  if (!cores.sync || app.platform !== "android") return false;
  const first = firstFree();
  if (first) {
    join(app, socket, first);
    return true;
  }
  if (firstApp === undefined) return false;
  const entry = { app, socket, joined: () => clearTimeout(alone) };
  const alone = setTimeout(() => {
    waiting.splice(waiting.indexOf(entry), 1);
    if (!socket.destroyed) attachAlone();
  }, waitFor);
  waiting.push(entry);
  return true;
}

/** A first app connected: it watches its screens, and the Android apps waiting for it join its core. */
export function firstConnected(connection: Connection) {
  if (connection.app.platform === "android") return;
  const opened = new Map<number, string>();
  screens.set(connection, opened);
  connection.heard = (line) => watch(connection, line);
  if (!cores.sync) return;
  const next = waiting.shift();
  if (next) {
    next.joined();
    if (!next.socket.destroyed) join(next.app, next.socket, connection);
    return;
  }
  // An Android app that opened before this one runs alone: it connects again and joins this core.
  joinAlone();
}

/** Synced dev starts: the Android apps connected now join the first app's core. */
export function startSync() {
  if (cores.sync) return;
  cores.sync = true;
  joinAlone();
}

/** Android apps running on a core of their own connect again, to join the first app's. */
function joinAlone() {
  if (!firstFree()) return;
  for (const connection of cores.connections)
    if (connection.app.platform === "android" && connection.core.partner !== connection)
      connection.socket.destroy();
}

const firstFree = () =>
  [...cores.connections].find(
    (each) => each.app.platform !== "android" && !each.core.partner && !each.socket.destroyed,
  );

function join(app: App, socket: Socket, first: Connection) {
  const { core } = first;
  firstApp = first.app.id;
  const swapping: Swapping[] = [];
  const connection: Connection = {
    app,
    socket,
    core,
    outdated: false,
    swap(made) {
      swapping.push(made);
      socket.write(`${made.line}\n\n`);
    },
  };
  const opened = new Map<number, string>();
  screens.set(connection, opened);
  cores.connections.add(connection);
  core.partner = connection;

  const write = (lines: string[]) => socket.write(`${lines.join("\n")}\n\n`);
  socket.write('{"attached":true}\n');
  for (const each of cores.swaps)
    if (each.into === app.app && !each.made.has(app.id)) connection.swap(each);
  if (core.values.size > 0) write([...core.values.values()]);
  // The core it joins is already running, with its values.
  show(app);

  const own = core.toApp;
  core.toApp = (lines) => {
    const { mine, theirs } = split(lines);
    if (mine.length > 0) own(mine);
    if (theirs.length === 0) return;
    write(theirs);
  };

  let partial = "";
  function read(data: string) {
    const lines = (partial + data).split("\n");
    partial = lines.pop()!;
    const kept = lines.filter((line) => line !== "" && !swapped(app, line, swapping));
    toCore(
      core,
      kept.flatMap((line) => {
        if (line.includes('"open":')) opening();
        watch(connection, line, first);
        const shifted = fromPartner(line);
        return shifted === undefined ? [] : [shifted];
      }),
    );
  }
  socket.on("data", read).resume();
  socket.on("close", () => left(connection, own));
  // The Android app opens its first screens as it starts: once they've stopped coming, it goes where the first app is.
  const joinedAt = Date.now();
  let caughtUp = false;
  let catching = setTimeout(caughtUpNow, settle);
  function caughtUpNow() {
    caughtUp = true;
    catchUp(first, connection);
  }
  function opening() {
    if (caughtUp) return;
    clearTimeout(catching);
    catching = setTimeout(
      caughtUpNow,
      Math.min(settle, Math.max(0, joinedAt + settleAtMost - Date.now())),
    );
  }
  if (!cores.reloading.has(app.id)) {
    print(`${label(app)} shares the core of ${label(first.app)}`);
    tell({ type: "connected", app });
  }
}

function left(connection: Connection, own: (lines: string[]) => void) {
  const { app, core } = connection;
  cores.connections.delete(connection);
  if (core.partner === connection) {
    core.partner = undefined;
    core.toApp = own;
  }
  setTimeout(() => {
    if ([...cores.connections].some((other) => other.app.id === app.id)) return;
    tell({ type: "gone", app });
  }, 1500);
}

const reply = /^(\{"op":"(?:reply|fail)","id":)(\d+)/;

/** The core's lines for each app, read as text: the Android app's replies and screen values go to it, with its own ids, and the core's own values to both. */
function split(lines: string[]) {
  const mine: string[] = [];
  const theirs: string[] = [];
  for (const line of lines) {
    if (line.startsWith('{"op":"reply"') || line.startsWith('{"op":"fail"')) {
      const found = reply.exec(line);
      const id = Number(found?.[2] ?? 0);
      if (found && id >= shift) theirs.push(found[1] + (id - shift) + line.slice(found[0].length));
      else mine.push(line);
      continue;
    }
    if (!line.startsWith('{"op":"state"') && !line.startsWith('{"op":"event"')) {
      mine.push(line);
      continue;
    }
    const { head, model, echo } = valueParts(line);
    const own = (seq: number) => (seq >= shift ? seq - shift : 0);
    if (model >= shift) theirs.push(valueLine(head, model - shift, own(echo)));
    else if (model > 0) mine.push(line);
    else if (echo === 0) {
      mine.push(line);
      theirs.push(line);
    } else if (echo >= shift) {
      theirs.push(valueLine(head, 0, echo - shift));
      mine.push(valueLine(head, 0, 0));
    } else {
      mine.push(line);
      theirs.push(valueLine(head, 0, 0));
    }
  }
  return { mine, theirs };
}

/** An Android app's line for the shared core: calls, screens and inputs with their ids shifted. Its device news, restored values and calls made again after a reload are the first app's to send. */
function fromPartner(line: string): string | undefined {
  const message = JSON.parse(line) as Message;
  const shiftIn = (key: "id" | "model" | "seq" | "release") => {
    if ((message[key] ?? 0) > 0) message[key]! += shift;
  };
  if (message.call !== undefined) {
    if (message.id === -1) return undefined;
    shiftIn("id");
    shiftIn("model");
  } else if (message.open !== undefined) shiftIn("model");
  else if (message.input !== undefined) {
    shiftIn("model");
    shiftIn("seq");
  } else if (message.release !== undefined) shiftIn("release");
  else return undefined;
  return JSON.stringify(message);
}

/** Notes a screen an app opened or closed, and has the app sharing its core do the same, unless it already has. */
function watch(from: Connection, line: string, other = from.core.partner) {
  if (!line.includes('"open":') && !line.includes('"release":')) return;
  const opened = screens.get(from);
  if (!opened) return;
  const message = JSON.parse(line) as Message;
  const theirs = other && screens.get(other);
  if (message.open !== undefined && message.model !== undefined) {
    const screen = JSON.stringify({ name: message.open, args: message.args ?? "[]" });
    opened.set(message.model, screen);
    if (other && theirs && !has(theirs, screen)) follow(other, screen, "open");
  } else if (message.release !== undefined) {
    const screen = opened.get(message.release);
    opened.delete(message.release);
    if (screen && other && theirs && has(theirs, screen)) follow(other, screen, "close");
  }
}

/** Opens on the Android app the screens the first app has open and it doesn't, in the order they were opened. */
function catchUp(first: Connection, partner: Connection) {
  if (partner.socket.destroyed || first.core.partner !== partner) return;
  const theirs = screens.get(partner)!;
  const mine = [...(screens.get(first)?.entries() ?? [])].sort(([a], [b]) => a - b);
  for (const [, screen] of mine) if (!has(theirs, screen)) follow(partner, screen, "open");
}

const has = (opened: Map<number, string>, screen: string) => [...opened.values()].includes(screen);

function follow(to: Connection, screen: string, value: "open" | "close") {
  const { name, args } = JSON.parse(screen) as { name: string; args: string };
  to.socket.write(`${JSON.stringify({ op: "follow", name, args, value })}\n\n`);
}
