// Set up by tscore dev before the core's tests, and imported by them for these helpers. The core's I/O is answered
// by Node with storage in memory; fetches can be answered by URL prefix and native calls by the test; time moves only
// when the test moves it; random values come from a seed.
import { startNodeHost, type FetchStub, type NativeAnswer, type WaitingNative } from "./node.ts";

const natives = new Map<string, NativeAnswer>();
const fetches = new Map<string, FetchStub>();
export const host = startNodeHost({ natives, fetches });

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

/** Dates read the test's clock. */
globalThis.Date = class extends Date {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(now);
    else super(...(args as [number, number]));
  }
  static override now = () => now;
} as DateConstructor;

let seed = 1;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
Math.random = random;
crypto.getRandomValues = (<T extends ArrayBufferView | null>(array: T): T => {
  if (array) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
  }
  return array;
}) as typeof crypto.getRandomValues;

const units: Record<string, number> = { ms: 1, s: 1000, min: 60000, h: 3600000 };

function duration(time: number | string): number {
  if (typeof time === "number") return time;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|min|h)$/.exec(time.trim());
  if (!match) throw new Error(`write a time like 250, "5 s", "2 min" or "1 h", not ${time}`);
  return Number(match[1]) * units[match[2]!]!;
}

const turn = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));

/** The test's clock. It starts at 2026-01-01T00:00:00Z and moves only when the test moves it. */
export const clock = {
  now: () => now,
  /** Moves time forward, firing each timer that comes due, in order. */
  async advance(time: number | string): Promise<void> {
    const until = now + duration(time);
    for (;;) {
      await turn();
      const next = timers.filter((timer) => timer.due <= until).sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      now = Math.max(now, next.due);
      fireDue();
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
      const next = timers.filter((timer) => timer.every === null).sort((a, b) => a.due - b.due)[0];
      if (!next) return;
      now = Math.max(now, next.due);
      fireDue();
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
      const next = timers.sort((a, b) => a.due - b.due)[0];
      if (!next) continue;
      now = Math.max(now, next.due);
      fireDue();
    }
    return await watched;
  },
};

/** Answers each fetch whose URL starts with the prefix; the longest prefix wins. */
export function answerFetch(prefix: string, response: Exclude<FetchStub, { fail: string }>): void {
  fetches.set(prefix, response);
}

/** Fails each fetch whose URL starts with the prefix, with a code such as offline or timeout. */
export function failFetch(prefix: string, code: string, message?: string): void {
  fetches.set(prefix, { fail: code, message });
}

/** How many fetches went to URLs starting with the prefix. */
export function fetchCount(prefix = ""): number {
  return host.fetched.filter((url) => url.startsWith(prefix)).length;
}

/** Answers every call to a native interface's method, by "interface.method". A stream's answer is the list of values it sends. */
export function answerNative(name: string, answer: NativeAnswer): void {
  natives.set(name, answer);
}

/** Native calls waiting for the test to answer, oldest first. Answering one removes it. */
export function waiting(name?: string): WaitingNative[] {
  return host.waiting.filter((call) => name === undefined || call.name === name);
}

/** The oldest waiting call to a native method, taken off the list so the test can answer it. */
export function nextNative(name: string): WaitingNative {
  const index = host.waiting.findIndex((call) => call.name === name);
  if (index < 0)
    throw new Error(
      `nothing is waiting for ${name}; waiting: ${host.waiting.map((call) => call.name).join(", ") || "nothing"}`,
    );
  return host.waiting.splice(index, 1)[0]!;
}

/** Tells the core the app went to the background, or came back. */
export function setActive(active: boolean): void {
  host.system({ active });
}

/** Tells the core the network went away, or came back. */
export function setOnline(online: boolean): void {
  host.system({ online });
}

/** Fails if the core met a failure the test didn't arrange: a request the host refused, or an error it logged. */
export function expectNoFailures(): void {
  if (host.failures.length > 0)
    throw new Error(`the core met failures nobody arranged:\n${host.failures.join("\n")}`);
}

/** Forgets stubs, answers, waiting calls, counts and failures, and puts the clock back. Call it in beforeEach. */
export function reset(): void {
  natives.clear();
  fetches.clear();
  host.waiting.length = 0;
  host.fetched.length = 0;
  host.failures.length = 0;
  host.values.length = 0;
  timers = [];
  now = start;
  seed = 1;
}
