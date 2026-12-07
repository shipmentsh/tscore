import { useEffect, useState, useSyncExternalStore } from "react";

import { whileOpening } from "./derived.ts";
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

type Opened<M> = { key: string; value: M; made: (() => void)[]; stopped: boolean };

/** Stops what a render opened and React threw away, such as Strict Mode's second state. */
const abandoned = new FinalizationRegistry<(() => void)[]>((made) => {
  for (const each of made) each();
});

function openWith<A extends unknown[], M>(open: (...args: A) => M, args: A): Opened<M> {
  const opened = {
    key: JSON.stringify(args),
    ...whileOpening(() => open(...args)),
    stopped: false,
  };
  if (typeof document === "undefined") stop(opened);
  else abandoned.register(opened, opened.made, opened);
  return opened;
}

function stop(opened: Opened<unknown>): void {
  if (opened.stopped) return;
  abandoned.unregister(opened);
  opened.stopped = true;
  for (const each of opened.made) each();
}

/** A screen model for a component, released when the component goes or its arguments change, as a native screen's is. */
export function useModel<A extends unknown[], M>(open: (...args: A) => M, ...args: A): M {
  const [opened, setOpened] = useState(() => openWith(open, args));
  const current = opened.key === JSON.stringify(args) ? opened : openWith(open, args);
  if (current !== opened) setOpened(current);
  useEffect(() => {
    if (!current.stopped) return () => stop(current);
    setOpened(openWith(open, args));
  }, [current]);
  return current.value;
}
