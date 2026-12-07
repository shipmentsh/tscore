// Who to tell when a database changes: listeners by path, told once per turn however many writes there were.
import { failure } from "./errors.ts";
import { log } from "./send.ts";

const listeners = new Map<string, Set<() => void>>();
const changed = new Set<string>();

/** Whether a statement may write. A read that names one of these words only costs a listener an extra read. */
export function writes(sql: string): boolean {
  return /\b(insert|update|delete|replace|create|drop|alter)\b/i.test(sql);
}

export function listen(path: string, listener: () => void): void {
  let set = listeners.get(path);
  if (set === undefined) listeners.set(path, (set = new Set<() => void>()));
  set.add(listener);
}

export function unlisten(path: string, listener: () => void): void {
  const set = listeners.get(path);
  if (set === undefined) return;
  set.delete(listener);
  if (set.size === 0) listeners.delete(path);
}

/** A write to the database at `path`, by this core or by another tab. */
export function databaseChanged(path: string): void {
  if (!listeners.has(path)) return;
  if (changed.size === 0) void Promise.resolve().then(tell);
  changed.add(path);
}

function tell(): void {
  const paths = [...changed];
  changed.clear();
  for (const path of paths) {
    const set = listeners.get(path);
    if (set === undefined) continue;
    for (const listener of set) {
      try {
        listener();
      } catch (error) {
        log("error", `A database change listener threw: ${failure(error).message}`);
      }
    }
  }
}
