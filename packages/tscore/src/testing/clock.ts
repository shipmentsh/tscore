// Time that moves only when the test moves it: the timer globals and Date read the test's clock.
import { host } from "./host.ts";

const start = Date.parse("2026-01-01T00:00:00Z");
const realSetTimeout = globalThis.setTimeout;
type Timer = { id: number; due: number; ms: number; run: () => void; every: number | null };
let timers: Timer[] = [];
let now = start;
let lastTimer = 0;

/** A timer's handle, shaped like Node's, as Node's own fetch arms its timers through the same globals. */
class Handle {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
  ref = () => this;
  unref = () => this;
  hasRef = () => false;
  refresh = () => {
    for (const timer of timers) if (timer.id === this.id) timer.due = now + timer.ms;
    return this;
  };
  [Symbol.toPrimitive] = () => this.id;
}

function schedule(run: () => void, ms: number, every: number | null): Handle {
  lastTimer += 1;
  timers.push({ id: lastTimer, due: now + Math.max(0, ms), ms: Math.max(0, ms), run, every });
  if (ms <= 0) realSetTimeout(() => fireDue(), 0);
  return new Handle(lastTimer);
}

function cancel(id: unknown): void {
  timers = timers.filter((timer) => timer.id !== Number(id));
}

function fireDue(): void {
  for (;;) {
    const due = timers
      .filter((timer) => timer.due <= now)
      .sort((a, b) => a.due - b.due || a.id - b.id)[0];
    if (!due) return;
    if (due.every === null) cancel(due.id);
    else due.due += Math.max(1, due.every);
    due.run();
  }
}

globalThis.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
  schedule(() => run(...args), ms, null)) as unknown as typeof setTimeout;
globalThis.setInterval = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
  schedule(() => run(...args), ms, ms)) as unknown as typeof setInterval;
globalThis.clearTimeout = cancel as typeof clearTimeout;
globalThis.clearInterval = cancel as typeof clearInterval;

globalThis.Date = class extends Date {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(now);
    else super(...(args as [number, number]));
  }
  static override now = () => now;
} as DateConstructor;

const units: Record<string, number> = { ms: 1, s: 1000, min: 60000, h: 3600000 };

function duration(time: number | string): number {
  if (typeof time === "number") return time;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|min|h)$/.exec(time.trim());
  if (!match) throw new Error(`write a time like 250, "5 s", "2 min" or "1 h", not ${time}`);
  return Number(match[1]) * units[match[2]!]!;
}

const turn = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));

/** The timer due first of those that pass the test. */
function earliest(test: (timer: Timer) => boolean): Timer | undefined {
  return timers.filter(test).sort((a, b) => a.due - b.due)[0];
}

/** Moves time to the timer, and fires every timer due by then. */
function fireAt(timer: Timer): void {
  now = Math.max(now, timer.due);
  fireDue();
}

/** The test's clock. It starts at 2026-01-01T00:00:00Z and moves only when the test moves it. */
export const clock = {
  now: () => now,
  /** Moves time forward, firing each timer that comes due, in order. */
  async advance(time: number | string): Promise<void> {
    const until = now + duration(time);
    for (;;) {
      await turn();
      const next = earliest((timer) => timer.due <= until);
      if (!next) break;
      fireAt(next);
    }
    now = until;
    await turn();
  },
  /** Runs until nothing is due or in flight, moving time to each timer in turn. Repeating timers are left alone. */
  async settle(): Promise<void> {
    for (let rounds = 0; rounds < 10000; rounds++) {
      await turn();
      if (host.inFlight > 0) {
        await new Promise((resolve) => realSetTimeout(resolve, 5));
        continue;
      }
      const next = earliest((timer) => timer.every === null);
      if (!next) return;
      fireAt(next);
    }
    throw new Error("the core didn't settle after 10000 rounds: something keeps scheduling work");
  },
  /** Settles until the promise is done, then gives its result: await clock.run(greet("Ada")). */
  async run<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const watched = promise.finally(() => {
      done = true;
    });
    watched.catch(() => {});
    for (let rounds = 0; rounds < 10000 && !done; rounds++) {
      await turn();
      if (done || host.inFlight > 0) continue;
      const next = earliest(() => true);
      if (next) fireAt(next);
    }
    return await watched;
  },
};

/** Forgets every timer, and puts the clock back to its start. */
export function resetClock(): void {
  timers = [];
  now = start;
}
