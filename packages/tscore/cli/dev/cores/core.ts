// One app's core: started on a runner from a bundle, fed the app's lines, and watched for turns that never end.
import type { CoreOutput, CoreStart, Reply } from "./messages.ts";
import { newRunner, type Runner } from "./runner.ts";
import { cores, print, start, stuckAfter, type Core } from "./state.ts";

/** Runners waiting for a core to run. */
const idle: Runner[] = [];

/** Keeps enough runners waiting for the next save. */
export function prepare() {
  while (idle.length < Math.max(1, cores.connections.size)) idle.push(newRunner());
}

export function startCore(bundle: string, number: number): Promise<Core> {
  const worker = idle.pop() ?? newRunner();
  worker.postMessage({ bundle, budgets: cores.budgets } satisfies CoreStart);
  const core: Core = {
    worker,
    build: number,
    early: [],
    toApp: () => {},
    waiting: 0,
    asked: new Map(),
  };
  return new Promise((resolve, reject) => {
    function tooSlow() {
      reject(new Error(`The core hasn't started in ${stuckAfter / 1000} s`));
      void worker.terminate();
    }
    const slow = setTimeout(tooSlow, stuckAfter);
    function heard(message: CoreOutput) {
      if ("ready" in message) {
        clearTimeout(slow);
        return resolve(core);
      }
      if ("failed" in message) {
        clearTimeout(slow);
        void worker.terminate();
        return reject(new Error(`The core failed as it started: ${message.failed}`));
      }
      sent(core, message);
    }
    function stopped(error: Error) {
      clearTimeout(slow);
      reject(new Error(`The core stopped: ${error.message}`));
      core.stopped?.("error", error.message);
    }
    worker.onMessage(heard);
    worker.onError(stopped);
  });
}

/** What the core's turns wrote: answers to tscore state and tscore call, then its logs, then the rest for its app. */
function sent(core: Core, { lines, handled }: { lines: string[]; handled: number }) {
  core.waiting -= handled;
  watchTurn(core);
  const rest = lines.filter((line) => !answered(core, line));
  if (rest.length === 0) return;
  logs(rest);
  if (core.early) core.early.push(...rest);
  else core.toApp(rest);
}

export function toCore(core: Core, lines: string[]) {
  for (const line of lines) core.worker.postMessage(line);
  core.waiting += lines.length;
  watchTurn(core);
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
