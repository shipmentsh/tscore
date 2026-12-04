// One app's core in Node, on a thread or in a process of its own: it has the names a compiled core has and no others, and everything it
// does outside itself goes through send() to the app.
import inspector from "node:inspector";
import process from "node:process";
import { setImmediate, setTimeout as nodeTimeout } from "node:timers";
import { parentPort, workerData } from "node:worker_threads";

import type { CoreInspect, CoreOutput, CoreStart } from "./messages.ts";

const parent = parentPort ?? process;
let budgets: Record<string, number> = {};
const turnBudget = 100;

const post = (message: CoreOutput) =>
  parentPort ? parentPort.postMessage(message) : process.send?.(message);
const failed = (error: unknown) => (error instanceof Error && error.stack) || String(error);

process.setSourceMapsEnabled(true);
process.on("uncaughtException", (error) => log("error", `Uncaught ${failed(error)}`));
process.on("unhandledRejection", (error) => log("error", `Uncaught ${failed(error)}`));

let out: string[] = [];
let handled = 0;
let flushing = false;
let turn: { line: string; started: number } | undefined;

function send(line: string) {
  out.push(line);
  flushSoon();
}

function log(level: string, message: string) {
  send(JSON.stringify({ op: "log", level, message }));
}

function flushSoon() {
  if (flushing) return;
  flushing = true;
  setImmediate(flush);
}

/** Sends what the core's turns wrote, so the app shows a turn's values together. */
function flush() {
  endTurn();
  flushing = false;
  const lines = out;
  const turns = handled;
  out = [];
  handled = 0;
  post({ lines, handled: turns });
}

/** The app times turns itself, but not these: to it, a turn here is one write to a socket. */
function endTurn() {
  if (!turn) return;
  const { line, started } = turn;
  turn = undefined;
  const took = performance.now() - started;
  if (took < turnBudget || inspector.url()) return;
  const call = /"call":"(\w+)"/.exec(line.slice(0, 200))?.[1];
  const budget = (call && budgets[call]) || turnBudget;
  if (took > budget)
    log(
      "warn",
      `a turn took ${Math.round(took)} ms, past its ${budget} ms budget, handling ${line.slice(0, 120)}`,
    );
}

/** Starts a turn: the core handles one of the app's lines. */
function handle(line: string, receive: (line: string) => void) {
  endTurn();
  turn = { line, started: performance.now() };
  handled += 1;
  flushSoon();
  receive(line);
}

/** Opens Node's debugger, once the core this one replaces has let the port go. */
function inspect(port: number, tries = 40) {
  inspector.open(port, "127.0.0.1");
  if (inspector.url()) return;
  if (tries > 0) nodeTimeout(() => inspect(port, tries - 1), 50);
  else console.error(`The core's debugger couldn't open port ${port}: another process holds it`);
}

const scope = globalThis as unknown as Record<string, unknown>;
const removed = parentPort ? (workerData as string[]) : process.argv.slice(2);
for (const name of removed) delete scope[name];
scope.send = send;

// Started before it's needed, as starting a thread takes longer than the rest of a reload.
process.on("disconnect", () => process.exit());
const start = await new Promise<CoreStart>((resolve) => parent.once("message", resolve));
budgets = start.budgets;
try {
  const { receive } = (await import(start.bundle)) as { receive: (line: string) => void };
  parent.on("message", (line: string | CoreInspect) =>
    typeof line === "string" ? handle(line, receive) : inspect(line.inspect),
  );
  post({ ready: true });
} catch (error) {
  post({ failed: failed(error) });
}
