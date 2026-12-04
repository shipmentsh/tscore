// SQLite's opfs-sahpool VFS allows one connection per site, so one tab owns the worker: the tab holding the Web Lock.
// Other tabs send their jobs over a BroadcastChannel, and when the owner closes, the next tab in line takes the lock,
// starts its own worker, and every tab sends again what its old owner left unanswered.
import type { Done, Job } from "./worker.ts";

type Waiting = { job: Job; resolve(value: unknown): void; reject(error: Error): void };
type Said =
  | { type: "ask"; id: string; job: Job }
  | { type: "answer"; done: Done }
  | { type: "owner" };

const waiting = new Map<string, Waiting>();
// Jobs sent to this tab's worker and not answered yet, from every tab, so a worker that fails to load can fail them.
const running = new Set<string>();
let tab = "";
let channel: BroadcastChannel | null = null;
let worker: Worker | null = null;
let failure: string | null = null;
let count = 0;

/** Runs a job in the owner's worker, starting this tab's place in line the first time. */
export function inWorker(job: Job): Promise<unknown> {
  if (channel === null) listen();
  const id = `${tab}:${++count}`;
  return new Promise((resolve, reject) => {
    waiting.set(id, { job, resolve, reject });
    send(id, job);
  });
}

function send(id: string, job: Job): void {
  if (worker !== null) run(id, job);
  else channel!.postMessage({ type: "ask", id, job } satisfies Said);
}

function run(id: string, job: Job): void {
  if (failure !== null) return finish({ id, ok: false, message: failure });
  running.add(id);
  worker!.postMessage({ id, job });
}

function finish(done: Done): void {
  running.delete(done.id);
  if (done.id.startsWith(`${tab}:`)) settle(done);
  else channel!.postMessage({ type: "answer", done } satisfies Said);
}

function settle(done: Done): void {
  const ask = waiting.get(done.id);
  if (ask === undefined) return;
  waiting.delete(done.id);
  if (done.ok) ask.resolve(done.value);
  else ask.reject(new Error(done.message));
}

function resend(): void {
  for (const [id, { job }] of waiting) send(id, job);
}

function listen(): void {
  // Made here, not at import: Workers refuse random values at the top level, and randomUUID needs a secure context.
  tab = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  // Held while the tab is open, so the worker can roll back a transaction the tab left open.
  void navigator.locks?.request(`tscore-tab-${tab}`, () => new Promise<void>(() => {}));
  channel = new BroadcastChannel("tscore-storage");
  channel.onmessage = ({ data }: MessageEvent<Said>) => {
    if (data.type === "ask" && worker !== null) run(data.id, data.job);
    else if (data.type === "answer") settle(data.done);
    else if (data.type === "owner") resend();
  };
  if (navigator.locks === undefined) own();
  else void navigator.locks.request("tscore-storage", () => new Promise<void>(() => own()));
}

function own(): void {
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "tscore" });
  worker.onmessage = ({ data }: MessageEvent<Done>) => finish(data);
  worker.onerror = (event) => {
    failure = `tscore's storage worker failed to load: ${event.message}`;
    console.error(failure);
    for (const id of running) finish({ id, ok: false, message: failure });
  };
  keep();
  channel!.postMessage({ type: "owner" } satisfies Said);
  resend();
}

/** Asks the browser not to clear the site's storage under pressure. Firefox asks the person, so it's left to the app there. */
function keep(): void {
  if (!navigator.userAgent.includes("Firefox")) void navigator.storage?.persist?.();
}
