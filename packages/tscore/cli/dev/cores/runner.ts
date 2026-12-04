import { fork } from "node:child_process";
import { extname, join } from "node:path";
import { Worker } from "node:worker_threads";

import type { CoreInspect, CoreOutput, CoreStart } from "./messages.ts";
import { start, tell } from "./state.ts";

/** What a core runs on: a thread, or under --inspect a process, since a thread paused at a breakpoint can't be stopped. */
export type Runner = {
  postMessage(message: string | CoreStart | CoreInspect): void;
  terminate(): unknown;
  onMessage(listener: (message: CoreOutput) => void): void;
  onError(listener: (error: Error) => void): void;
};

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
  ...start.webNames.filter(
    (name) => !["crypto", "CryptoKey", "performance", "console"].includes(name),
  ),
];

export function newRunner(): Runner {
  const file = join(import.meta.dirname, `worker${extname(import.meta.filename)}`);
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
    postMessage: (message) => {
      if (child.connected) child.send(message);
    },
    terminate: () => child.kill("SIGKILL"),
    onMessage: (listener) => child.on("message", listener),
    onError: (listener) =>
      child.on("exit", (code, signal) => {
        if (signal !== "SIGKILL") listener(new Error(`its process ended with ${signal ?? code}`));
      }),
  };
}
