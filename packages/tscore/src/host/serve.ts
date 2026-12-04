// What the core serves the host, by name: its calls, inputs, screen models, restores, background tasks and the
// device's news.
import type { CoreFailure } from "./errors.ts";

type Setter = (json: string, echo: number) => void;
type Call = (args: string) => Promise<string>;

/**
 * What happens when an action is called again before its last call finished: latest (a newer call's answer wins and
 * the older call fails as cancelled), queue (one at a time, in order) or parallel (all at once).
 */
export type Calls = "latest" | "queue" | "parallel";

/** One part of a screen model: a value to watch, an input to set, or an action to run. */
export type Part = {
  name: string;
  watch: ((listener: (json: string, echo: number) => void) => () => void) | null;
  set: Setter | null;
  run: Call | null;
  calls: Calls;
  events: boolean;
};

export type Served = {
  run: Call;
  calls: Calls;
  replay: boolean;
  started: number;
  tail: Promise<void>;
  running: number;
  queued: number;
  failure: CoreFailure | null;
};

type Model = {
  name: string;
  inputs: Map<string, Setter>;
  served: Map<string, Served>;
  stops: (() => void)[];
};

export const calls = new Map<string, Served>();
export const inputs = new Map<string, Setter>();
/** Open screen models, by the id the app picked. */
export const models = new Map<number, Model>();
export const openers = new Map<string, (id: number, args: string) => void>();
export const restorers = new Map<string, (json: string) => void>();
export const tasks = new Map<string, () => Promise<void>>();
/** What the host says about the device. It sends only what changed. */
export type SystemNews = {
  active?: boolean;
  online?: boolean;
  platform?: string;
  appVersion?: string;
  locale?: string;
  timeZone?: string;
};

let onSystem: ((news: SystemNews) => void) | null = null;
// What the host said before the core listened: a host may send its platform as it starts.
const early: SystemNews = {};

function served(run: Call, mode: Calls, replay: boolean): Served {
  return {
    run,
    calls: mode,
    replay,
    started: 0,
    tail: Promise.resolve(),
    running: 0,
    queued: 0,
    failure: null,
  };
}

export function serveCall(name: string, run: Call, mode: Calls, replay: boolean): void {
  calls.set(name, served(run, mode, replay));
}

export function serveInput(name: string, set: Setter): void {
  inputs.set(name, set);
}

/** A screen model the app opened, with its parts and what stops its values. */
export function serveModel(id: number, name: string, parts: Part[], stops: (() => void)[]): void {
  const model: Model = {
    name,
    inputs: new Map<string, Setter>(),
    served: new Map<string, Served>(),
    stops,
  };
  for (const part of parts) {
    const set = part.set;
    const run = part.run;
    if (set !== null) model.inputs.set(part.name, set);
    if (run !== null) model.served.set(part.name, served(run, part.calls, false));
  }
  models.set(id, model);
}

/** A screen model's opener. The app picks the model's id, so it can make the model at once and send inputs to it. */
export function serveOpen(name: string, open: (id: number, args: string) => void): void {
  openers.set(name, open);
}

/** A dev reload gives the new core the old one's state values. One that no longer fits its type is skipped. */
export function serveRestore(name: string, restore: (json: string) => void): void {
  restorers.set(name, restore);
}

export function serveSystem(handle: (news: SystemNews) => void): void {
  onSystem = handle;
  handle(early);
}

export function serveBackground(name: string, run: () => Promise<void>): void {
  tasks.set(name, run);
}

/** Passes the device's news to the core, once it listens. */
export function systemChanged(news: SystemNews): void {
  if (onSystem !== null) onSystem(news);
  else Object.assign(early, news);
}
