// tscore outside a compiled core: in Node for tests and tscore dev --core, and in the browser. native() returns the
// implementation the app provided, or else sends each call to the host, as a compiled core does.
import { startWebHost } from "./browser/host.ts";
import { nativeCall, nativeNotice, nativeStream, type State } from "./index.ts";
import { encode } from "./state.ts";

export * from "./index.ts";

type Kind = "call" | "notice" | "stream";

const provided = new Map<string, object>();
const kinds = new Map<string, Record<string, Kind>>();

/** Gives the core an implementation of a native interface where no Swift or Kotlin does: in the browser, or in a test. */
export function provide<T extends object>(name: string, implementation: T): void {
  provided.set(name, implementation);
}

export function native<T>(name: string): T {
  // then and toJSON stay undefined, so awaiting or printing the interface doesn't call the app.
  const get = (_: object, method: string | symbol) =>
    typeof method === "string" && method !== "then" && method !== "toJSON"
      ? (...args: unknown[]) => forward(name, method, args)
      : undefined;
  return new Proxy({}, { get }) as T;
}

/** Calls the implementation the app provided, or else sends the call to the host in its method's shape. */
function forward(name: string, method: string, args: unknown[]): unknown {
  const implementation = provided.get(name) as
    | Record<string, (...args: unknown[]) => unknown>
    | undefined;
  if (typeof implementation?.[method] === "function") return implementation[method](...args);
  const json = JSON.stringify(args.map((arg) => arg ?? null));
  const kind = kinds.get(name)?.[method];
  if (kind === "stream")
    return nativeStream(name, method, json, (value) => JSON.parse(value) as unknown);
  if (kind === "notice") return nativeNotice(name, method, json);
  return nativeCall(name, method, json).then((value) =>
    value === "" ? undefined : JSON.parse(value),
  );
}

/** @internal Which methods of a native interface are streams or notices, from its surface, so calls through the host take the right shape. */
export function describeNative(name: string, methods: Record<string, Kind>): void {
  kinds.set(name, methods);
}

/**
 * @internal tscore's Vite plugin calls this for each kept state of a core on a page: the value the page kept last is
 * back before the first render, and each change is kept in localStorage. Server rendering keeps nothing.
 */
export function keptOnWeb(name: string, value: State<unknown>): void {
  if (typeof document === "undefined") return;
  const key = `tscore.kept.${name}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) value.set(JSON.parse(saved));
  } catch (error) {
    console.warn(`tscore: ${name} couldn't be restored on this page: ${String(error)}`);
  }
  value.subscribe(() => {
    try {
      localStorage.setItem(key, encode(value.get()));
    } catch (error) {
      console.warn(`tscore: ${name} isn't kept on this page: ${String(error)}`);
    }
  });
}

// A compiled core, and tscore dev in Node, bring their own host.
if (typeof globalThis.send !== "function") startWebHost();
