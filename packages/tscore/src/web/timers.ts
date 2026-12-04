import { forget, nextID, open } from "../host/requests.ts";
import { post } from "../host/send.ts";

/** Timers that haven't fired, and each interval's next timer. Interval ids come from the same count, so either clear works for both, as on the web. */
const timers = new Set<number>();
const intervals = new Map<number, number>();

export function setTimeout(run: () => void, ms: number = 0): number {
  // As in browsers, a delay past 32 bits runs at once.
  const delay = ms > 2147483647 ? 1 : ms > 0 ? ms : 0;
  const id = open(JSON.stringify({ op: "timer", ms: delay }), () => {
    if (timers.delete(id)) run();
  });
  timers.add(id);
  return id;
}

export function setInterval(run: () => void, ms: number = 0): number {
  const interval = nextID();
  const tick = () => {
    if (!intervals.has(interval)) return;
    intervals.set(interval, setTimeout(tick, ms));
    run();
  };
  intervals.set(interval, setTimeout(tick, ms));
  return interval;
}

export function clearTimeout(id: number | undefined): void {
  if (id === undefined) return;
  const timer = intervals.get(id) ?? id;
  intervals.delete(id);
  if (!timers.delete(timer)) return;
  forget(timer);
  post(JSON.stringify({ op: "cancel", target: timer }));
}

export function clearInterval(id: number | undefined): void {
  clearTimeout(id);
}
