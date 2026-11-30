import { useSyncExternalStore } from "react";

import type { Derived, State } from "./index.ts";

/**
 * A core's value in a React component, which renders again when it changes. Server rendering and hydration show the
 * value it was made with, so a core only changes in the browser.
 */
export function useValue<T>(value: State<T> | Derived<T>): T {
  return useSyncExternalStore(
    value.subscribe,
    () => value.get(),
    () => value.initial,
  );
}
