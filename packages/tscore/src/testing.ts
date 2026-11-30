// Set up by tscore dev before the core's tests, and imported by them for these helpers. The core's I/O is answered
// by Node with storage in memory; fetches can be answered by URL prefix and native calls by the test; time moves only
// when the test moves it; random values come from a seed.
import type { FetchStub, NativeAnswer, WaitingNative } from "./node.ts";
import { resetClock } from "./testing/clock.ts";
import { fetches, host, natives } from "./testing/host.ts";
import { resetRandom } from "./testing/random.ts";

export { clock } from "./testing/clock.ts";
export { host } from "./testing/host.ts";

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
  resetClock();
  resetRandom();
}
