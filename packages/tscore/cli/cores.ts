// tscore dev's cores: bundles the core with rolldown and runs one for each debug app, in Node. An app connects, sends one
// line saying what it is, and then both sides write JSON lines, a blank line ending each of the core's turns. One
// connection is one core: to reload, the server closes it, and the app connects again to a core that's already running.
// On a thread of its own, so a check on the main one never holds up an app.
import { fork } from "node:child_process";
import { globSync, rmSync, writeSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, Worker, workerData } from "node:worker_threads";

import type { Rolldown } from "vite-plus";

import { reloadFolder } from "./build.ts";
import { reachPhones } from "./cable.ts";

/** What tscore dev starts this thread with. */
export type CoresStart = {
  /** The app's root, as its generated code names it. */
  root: string;
  port: number;
  /** tscore's src/. */
  source: string;
  /** The app's own rolldown, as a URL. */
  rolldown: string;
  /** The names tscore/web gives. */
  webNames: string[];
  /** Whether each core opens Node's debugger. */
  inspect: boolean;
};

export type ToCores =
  | { type: "bundle"; id: number; started: number }
  | { type: "api"; parts: Record<string, string>; budgets: Record<string, number> }
  /** What to swap in this app, now or when it connects again. One with `all` has what every swap before it had. */
  | { type: "swap"; into: string; line: string; all: boolean; started: number }
  /** This app was built again, so what it was swapping is in it. */
  | { type: "built"; into: string };

/** A swap, and the apps that have made it. */
type Swapping = Extract<ToCores, { type: "swap" }> & { made: Set<string> };

/** A running debug app: what its first line says. */
export type App = {
  id: string;
  /** Its reload folder, which is its project's. */
  folder: string;
  api: Record<string, string>;
  platform: string;
  device: string;
  /** Where a Swift app's own files are. */
  resources?: string;
  /** An Android app's package. */
  app?: string;
};

export type FromCores =
  | { type: "listening"; port: number }
  | { type: "bundled" }
  /** The bundle couldn't be made, or its core couldn't start. The check may say why better. */
  | { type: "failed"; id: number; message: string }
  | { type: "connected"; app: App }
  | { type: "gone"; app: App }
  | { type: "outdated"; app: App; changed: string[] }
  /** A core's process started or ended. */
  | { type: "process"; pid: number; running: boolean }
  | { type: "swapFailed"; app: App };

/** The first message to a core's thread. */
export type CoreStart = { bundle: string; budgets: Record<string, number> };
/** To a core's process: open Node's debugger on this port. */
export type CoreInspect = { inspect: number };
export type CoreOutput =
  | { lines: string[]; handled: number }
  | { ready: true }
  | { failed: string };

/** What a core runs on: a thread, or under --inspect a process, since a thread paused at a breakpoint can't be stopped. */
type Runner = {
  postMessage(message: string | CoreStart | CoreInspect): void;
  terminate(): unknown;
  onMessage(listener: (message: CoreOutput) => void): void;
  onError(listener: (error: Error) => void): void;
};

type Core = {
  worker: Runner;
  build: number;
  /** Lines the core sent before its app connected, then nothing. */
  early: string[] | undefined;
  toApp: (lines: string[]) => void;
  waiting: number;
  /** tscore state and tscore call, waiting for the core's answer. */
  asked: Map<number, (reply: Reply) => void>;
  stuck?: ReturnType<typeof setTimeout> | undefined;
  /** Its thread died or is stuck, once it runs for an app. */
  stopped?: (code: string, why: string) => void;
};
type Reply = { ok: boolean; value?: string; code?: string; message?: string };
/** What tscore state and tscore call send: a call for the core of the app that connected last, on Android or not. */
export type Ask = { call: string; args: string; model: number; android: boolean };
type Connection = {
  app: App;
  socket: Socket;
  core: Core;
  outdated: boolean;
  swap(made: Swapping): void;
};

const start = workerData as CoresStart;
const stage = join(start.root, ".tscore", "dev");
const stuckAfter = 10000;

/** What Node has that a compiled core doesn't. */
const nodeNames = [
  "process",
  "Buffer",
  "global",
  "setImmediate",
  "clearImmediate",
  "navigator",
  "localStorage",
  "sessionStorage",
  "Storage",
  "BroadcastChannel",
  "MessageChannel",
  "MessagePort",
  "EventSource",
  "WebAssembly",
];
const removed = [
  ...nodeNames,
  // tscore's own crypto and performance call the built-in ones.
  ...start.webNames.filter((name) => !["crypto", "performance", "console"].includes(name)),
];

let build = 0;
let bundling: Promise<void> | undefined;
let next: { id: number; started: number } | undefined;
/** The last build that bundled and started. */
let good: { bundle: string; build: number } | undefined;
let api: Record<string, string> = {};
let budgets: Record<string, number> = {};
const connections = new Set<Connection>();
/** Cores already running, for the apps about to connect. */
const spares: Core[] = [];
/** Threads waiting for a core to run. */
const idle: Runner[] = [];
/** Apps that connected before a build was good. */
const early: { app: App; socket: Socket }[] = [];
/** When the save being shown began, by app. */
const reloading = new Map<string, number>();
/** Each app's debugger port. */
const inspecting = new Map<string, number>();
/** Apps whose core stopped in this build. */
const stoppedOnce = new Set<string>();
const told = new Set<string>();
/** What apps are still to swap, the oldest first. One with `all` stays, for an app that's opened again. */
let swaps: Swapping[] = [];

const tell = (message: FromCores) => parentPort!.postMessage(message);
/** Straight to the terminal: the main thread may be checking. */
const print = (text: string) => void writeSync(1, `${text}\n`);

for (const file of globSync("core-*.mjs*", { cwd: stage })) rmSync(join(stage, file));
prepare();

parentPort!.on("message", (message: ToCores) => {
  if (message.type === "bundle") bundle(message.id, message.started);
  else if (message.type === "swap") {
    const { into, all } = message;
    if (all) swaps = swaps.filter((each) => each.into !== into);
    swaps.push({ ...message, made: new Set() });
    for (const each of connections) if (intoOf(each.app) === into) each.swap(swaps.at(-1)!);
  } else if (message.type === "built") swaps = swaps.filter((each) => each.into !== message.into);
  else {
    api = message.parts;
    budgets = message.budgets;
    for (const connection of connections) checkApi(connection);
  }
});

/** Bundles the save, or the latest one once the running bundle is done. */
function bundle(id: number, started: number) {
  if (bundling) return void (next = { id, started });
  bundling = bundleOnce(started)
    .catch((error: Error & { errors?: Error[] }) =>
      tell({
        type: "failed",
        id,
        message: (error.errors ?? [error]).map((each) => each.message).join("\n"),
      }),
    )
    .finally(() => {
      bundling = undefined;
      const again = next;
      next = undefined;
      if (again) bundle(again.id, again.started);
    });
}

async function bundleOnce(started: number) {
  const number = ++build;
  const file = join(stage, `core-${number}.mjs`);
  const { rolldown } = (await import(start.rolldown)) as typeof Rolldown;
  const web = join(start.source, "web.ts");
  const node = join(stage, "node.ts");
  const made = await rolldown({
    input: join(stage, "entry.ts"),
    cwd: start.root,
    platform: "browser",
    resolve: {
      conditionNames: ["scriptc", "browser", "module", "import", "default"],
      alias: {
        "tscore/web": web,
        "tscore/native": join(start.source, "native.ts"),
        tscore: join(stage, "tscore.ts"),
      },
    },
    transform: {
      inject: Object.fromEntries([
        ...start.webNames.map((name) => [name, [web, name]]),
        ...["process", "setImmediate", "clearImmediate", "global"].map((name) => [
          name,
          [node, name],
        ]),
      ]) as Record<string, [string, string]>,
    },
    plugins: [
      {
        name: "tscore",
        resolveId: {
          filter: { id: /^node:/ },
          handler(id, importer) {
            this.error(`${importer ?? "the core"} imports ${id}, and a compiled core has no Node`);
          },
        },
      },
    ],
    onLog(level, message, show) {
      if (message.code === "UNRESOLVED_IMPORT") return show("error", message);
      if (level === "warn" && message.code === "EVAL") return;
      show(level, message);
    },
  });
  await made.write({ format: "esm", file, sourcemap: true, codeSplitting: false });
  await made.close();
  rmSync(join(stage, `core-${number - 3}.mjs`), { force: true });
  rmSync(join(stage, `core-${number - 3}.mjs.map`), { force: true });

  // Each app's next core starts before its last one stops. A core that fails to start leaves the running ones alone.
  const bundle = pathToFileURL(file).href;
  const current = [...connections].filter((connection) => !connection.outdated);
  const fresh = await Promise.all(
    Array.from({ length: Math.max(1, current.length + early.length) }, () =>
      startCore(bundle, number),
    ),
  );
  for (const spare of spares.splice(0)) void spare.worker.terminate();
  spares.push(...fresh);
  good = { bundle, build: number };
  stoppedOnce.clear();
  for (const { app, socket } of early.splice(0)) void attach(app, socket);
  for (const connection of current) {
    reloading.set(connection.app.id, started);
    connection.socket.destroy();
  }
  tell({ type: "bundled" });
}

function newWorker(): Runner {
  const file = join(import.meta.dirname, `core-worker${extname(import.meta.filename)}`);
  if (!start.inspect) {
    const worker = new Worker(file, { workerData: removed });
    return {
      postMessage: (message) => worker.postMessage(message),
      terminate: () => worker.terminate(),
      onMessage: (listener) => worker.on("message", listener),
      onError: (listener) => worker.on("error", listener),
    };
  }
  const child = fork(file, removed, { stdio: ["ignore", "inherit", "ignore", "ipc"] });
  const pid = child.pid!;
  tell({ type: "process", pid, running: true });
  child.on("exit", () => tell({ type: "process", pid, running: false }));
  child.on("error", () => {});
  return {
    postMessage: (message) => void (child.connected && child.send(message)),
    terminate: () => child.kill("SIGKILL"),
    onMessage: (listener) => child.on("message", listener),
    onError: (listener) =>
      child.on("exit", (code, signal) => {
        if (signal !== "SIGKILL") listener(new Error(`its process ended with ${signal ?? code}`));
      }),
  };
}

/** The app's debugger port, which its next cores keep: 9229, as Node's own, or the next that's free. */
async function inspectPort(app: App): Promise<number> {
  const known = inspecting.get(app.id);
  if (known) return known;
  const isFree = (port: number) =>
    new Promise<boolean>((resolve) => {
      const probe = createServer().once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
  let port = 9229;
  while ([...inspecting.values()].includes(port) || !(await isFree(port))) port += 1;
  inspecting.set(app.id, port);
  print(
    `${label(app)}'s core can be debugged on port ${port}: attach your editor, or open chrome://inspect`,
  );
  return port;
}

/** Keeps enough threads waiting for the next save. */
function prepare() {
  while (idle.length < Math.max(1, connections.size)) idle.push(newWorker());
}

function startCore(bundle: string, number: number): Promise<Core> {
  const worker = idle.pop() ?? newWorker();
  worker.postMessage({ bundle, budgets } satisfies CoreStart);
  const core: Core = {
    worker,
    build: number,
    early: [],
    toApp: () => {},
    waiting: 0,
    asked: new Map(),
  };
  return new Promise((resolve, reject) => {
    const slow = setTimeout(() => {
      reject(new Error(`The core hasn't started in ${stuckAfter / 1000} s`));
      void worker.terminate();
    }, stuckAfter);
    worker.onMessage((message) => {
      if ("ready" in message) {
        clearTimeout(slow);
        return resolve(core);
      }
      if ("failed" in message) {
        clearTimeout(slow);
        void worker.terminate();
        return reject(new Error(`The core failed as it started: ${message.failed}`));
      }
      core.waiting -= message.handled;
      watchTurn(core);
      const lines = message.lines.filter((line) => !answered(core, line));
      if (lines.length === 0) return;
      logs(lines);
      if (core.early) core.early.push(...lines);
      else core.toApp(lines);
    });
    worker.onError((error) => {
      clearTimeout(slow);
      reject(new Error(`The core stopped: ${error.message}`));
      core.stopped?.("error", error.message);
    });
  });
}

/** Takes a reply to tscore state or tscore call, which have ids below the app's own. */
function answered(core: Core, line: string): boolean {
  const id = Number(/^\{"op":"(?:reply|fail)","id":(-\d+)/.exec(line)?.[1] ?? 0);
  const reply = core.asked.get(id);
  if (!reply) return false;
  core.asked.delete(id);
  const { value, error } = JSON.parse(line) as { value?: string; error?: Reply };
  reply(
    error ? { ok: false, code: error.code!, message: error.message! } : { ok: true, value: value! },
  );
  return true;
}

let lastAsked = -1;

async function ask({ call, args, model, android }: Ask): Promise<Reply> {
  const connection = [...connections]
    .filter(({ app }) => (app.platform === "android") === android)
    .at(-1);
  if (!connection)
    return {
      ok: false,
      code: "offline",
      message: `no ${android ? "Android " : ""}debug app is connected to tscore dev`,
    };
  const { core } = connection;
  const id = --lastAsked;
  return new Promise((resolve) => {
    core.asked.set(id, resolve);
    toCore(core, [JSON.stringify({ id, call, args, ...(model === 0 ? {} : { model }) })]);
  });
}

function toCore(core: Core, lines: string[]) {
  for (const line of lines) core.worker.postMessage(line);
  core.waiting += lines.length;
  watchTurn(core);
}

/** Native code can't stop a turn that never ends, so a compiled core's app sticks. Here, the core can start again. */
function watchTurn(core: Core) {
  clearTimeout(core.stuck);
  core.stuck = undefined;
  if (core.waiting <= 0 || start.inspect) return;
  core.stuck = setTimeout(() => {
    void core.worker.terminate();
    core.stopped?.("timeout", `a turn ran past ${stuckAfter / 1000} s`);
  }, stuckAfter);
}

function logs(lines: string[]) {
  for (const line of lines) {
    if (!line.startsWith('{"op":"log"')) continue;
    const { level, message } = JSON.parse(line) as { level: string; message: string };
    if (level !== "debug") print(level === "info" ? message : `${level}: ${message}`);
  }
}

const server: Server = createServer((socket) => {
  socket.setNoDelay(true);
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  let first = "";
  const read = (data: string) => {
    first += data;
    const end = first.indexOf("\n");
    if (end < 0 && first.length < 65536) return;
    socket.off("data", read);
    const request = requestIn(first.slice(0, Math.max(end, 0)));
    if (request?.attach) void attach(request.attach, socket);
    else if (request?.ask)
      void ask(request.ask).then((reply) => socket.end(`${JSON.stringify(reply)}\n`));
    else socket.destroy();
  };
  socket.on("data", read);
});
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  server.listen({ port: 0, host: "127.0.0.1" });
});
server.on("listening", () => {
  const address = server.address();
  if (!address || typeof address !== "object") return;
  tell({ type: "listening", port: address.port });
  reachPhones(start.port, reloadFolder(start), address.port);
});
server.listen({ port: start.port, host: "127.0.0.1" });

function requestIn(line: string): { attach?: App; ask?: Ask } | undefined {
  try {
    return JSON.parse(line) as { attach?: App; ask?: Ask };
  } catch {}
}

/** Runs a core for an app that connected, or waits for one that starts. */
async function attach(app: App, socket: Socket) {
  const refuse = (why: string) => socket.end(`${JSON.stringify({ refused: why })}\n`);
  if (app.folder !== reloadFolder(start)) return refuse(`this is tscore dev for ${start.root}`);
  const changed = changedIn(app);
  if (changed.length > 0) {
    outdated(app, changed);
    return refuse(`the core's API changed (${changed.join(", ")}): build the app again`);
  }
  if (!good) {
    early.push({ app, socket });
    return;
  }
  const core = spares.pop() ?? (await startCore(good.bundle, good.build).catch(() => undefined));
  if (!core) return socket.destroy();
  if (socket.destroyed) return void core.worker.terminate();
  const swapping: Swapping[] = [];
  const swap = (made: Swapping) => {
    swapping.push(made);
    socket.write(`${made.line}\n\n`);
  };
  const connection: Connection = { app, socket, core, outdated: false, swap };
  connections.add(connection);

  const write = (lines: string[]) => socket.write(`${lines.join("\n")}\n\n`);
  socket.write('{"attached":true}\n');
  for (const each of swaps) if (each.into === intoOf(app) && !each.made.has(app.id)) swap(each);
  if (core.early && core.early.length > 0) write(core.early);
  core.early = undefined;
  if (start.inspect) void inspectPort(app).then((inspect) => core.worker.postMessage({ inspect }));
  // A core that stops twice in one build would keep stopping, so it waits for the next.
  core.stopped = (code, why) => {
    core.stopped = undefined;
    for (const reply of core.asked.values()) reply({ ok: false, code, message: why });
    core.asked.clear();
    const again = stoppedOnce.has(app.id);
    stoppedOnce.add(app.id);
    print(
      `The core for ${label(app)} stopped: ${why}. ${again ? "Saving starts it again." : "Starting it again."}`,
    );
    if (!again) socket.destroy();
  };
  let shown = false;
  core.toApp = (lines) => {
    write(lines);
    if (!shown) show(app);
    shown = true;
  };
  let partial = "";
  socket.on("data", (data: string) => {
    const lines = (partial + data).split("\n");
    partial = lines.pop()!;
    toCore(
      core,
      lines.filter((line) => !swapped(app, line, swapping)),
    );
  });
  socket.on("close", () => {
    connections.delete(connection);
    clearTimeout(core.stuck);
    core.stopped = undefined;
    for (const reply of core.asked.values())
      reply({ ok: false, code: "reload", message: "the core reloaded during this call" });
    void core.worker.terminate();
    // A reload closes it too, and the app is back at once.
    setTimeout(() => {
      if ([...connections].some((other) => other.app.id === app.id)) return;
      inspecting.delete(app.id);
      tell({ type: "gone", app });
    }, 1500);
  });
  prepare();
  if (!reloading.has(app.id)) {
    print(`Running the core for ${label(app)}`);
    tell({ type: "connected", app });
  }
}

const intoOf = (app: App) => app.resources ?? app.app;

/** Takes an app's word that it made the oldest swap it was sent. */
function swapped(app: App, line: string, swapping: Swapping[]): boolean {
  if (!line.startsWith('{"swapped"')) return false;
  const made = swapping.shift();
  if (!made) return true;
  if (!made.all) swaps = swaps.filter((each) => each !== made);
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
function show(app: App) {
  const started = reloading.get(app.id);
  if (started === undefined) return;
  reloading.delete(app.id);
  print(
    `Reloaded ${label(app)} in ${Math.round(performance.timeOrigin + performance.now() - started)} ms`,
  );
}

const label = (app: App) => `${app.device || app.platform}`;

/** The exports the app was built with that are gone or different now. */
function changedIn(app: App): string[] {
  if (Object.keys(api).length === 0) return [];
  return Object.keys(app.api).filter((name) => api[name] !== app.api[name]);
}

function checkApi(connection: Connection) {
  const changed = changedIn(connection.app);
  connection.outdated = changed.length > 0;
  if (connection.outdated) outdated(connection.app, changed);
}

function outdated(app: App, changed: string[]) {
  const key = `${app.id} ${changed.map((name) => `${name}${api[name]}`).join(" ")}`;
  if (told.has(key)) return;
  told.add(key);
  tell({ type: "outdated", app, changed });
}
