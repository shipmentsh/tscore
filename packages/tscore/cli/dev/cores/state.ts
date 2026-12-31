// What the cores' thread knows: how it was started, the apps connected to it, and the cores running for them.
import { writeSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import type { App, CoresStart, FromCores, Reply, ToCores } from "./messages.ts";
import type { Runner } from "./runner.ts";

export const start = workerData as CoresStart;
/** Where the bundles go, beside what they're made from. */
export const stage = join(start.root, ".tscore", "dev");
export const stuckAfter = 10000;

/** A swap, and the apps that have made it. */
export type Swapping = Extract<ToCores, { type: "swap" }> & { made: Set<string> };

export type Core = {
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
  /** The last line of each of its own states, for an app that joins it. */
  values: Map<string, string>;
  /** The Android app that shares it, in synced dev. */
  partner?: Connection | undefined;
};

export type Connection = {
  app: App;
  socket: Socket;
  core: Core;
  outdated: boolean;
  swap(made: Swapping): void;
  /** Each line it sent, as the core gets it, before it goes on. */
  heard?: ((line: string) => void) | undefined;
};

export const cores = {
  /** The last build that bundled and started. */
  good: undefined as { bundle: string; build: number } | undefined,
  api: {} as Record<string, string>,
  budgets: {} as Record<string, number>,
  /** The localhost ports the core's grants name: the only ones a phone may reach. */
  ports: [] as number[],
  connections: new Set<Connection>(),
  /** Cores already running, for the apps about to connect. */
  spares: [] as Core[],
  /** Apps that connected before a build was good. */
  early: [] as { app: App; socket: Socket }[],
  /** When the save being shown began, by app. */
  reloading: new Map<string, number>(),
  /** Apps whose core stopped in this build. */
  stoppedOnce: new Set<string>(),
  /** Whether an Android app shares the core of the iPhone or Mac app. */
  sync: false,
  /** What apps are still to swap, the oldest first. One with `all` stays, for an app that's opened again. */
  swaps: [] as Swapping[],
};

export const tell = (message: FromCores) => parentPort!.postMessage(message);
/** Straight to the terminal: the main thread may be checking. */
export const print = (text: string) => void writeSync(1, `${text}\n`);

export const label = (app: App) => app.device || app.platform;
/** What a swap goes into: a Swift app's files, or an Android app's package. */
export const intoOf = (app: App) => app.resources ?? app.app;
