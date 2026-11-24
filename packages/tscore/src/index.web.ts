// tscore outside a compiled core: in Node for tests and tscore dev --core, and in the browser. native() returns the
// implementation the app provided, or else sends each call to the host, as a compiled core does.
import { nativeCall, nativeNotice, nativeStream } from "./index.ts";

export * from "./index.ts";

type Kind = "call" | "notice" | "stream";

const provided = new Map<string, object>();
const kinds = new Map<string, Record<string, Kind>>();

/** Gives the core an implementation of a native interface where no Swift or Kotlin does: in the browser, or in a test. */
export function provide<T extends object>(name: string, implementation: T): void {
  provided.set(name, implementation);
}

export function native<T>(name: string): T {
  return new Proxy(
    {},
    {
      get(_, method) {
        if (typeof method !== "string") return undefined;
        return (...args: unknown[]) => {
          const implementation = provided.get(name) as
            | Record<string, (...args: unknown[]) => unknown>
            | undefined;
          if (implementation?.[method]) return implementation[method](...args);
          const json = JSON.stringify(args.map((arg) => arg ?? null));
          const kind = kinds.get(name)?.[method];
          if (kind === "stream")
            return nativeStream(name, method, json, (value) => JSON.parse(value) as unknown);
          if (kind === "notice") return nativeNotice(name, method, json);
          return nativeCall(name, method, json).then((value) =>
            value === "" ? undefined : JSON.parse(value),
          );
        };
      },
    },
  ) as T;
}

/** @internal Which methods of a native interface are streams or notices, from its surface, so calls through the host take the right shape. */
export function describeNative(name: string, methods: Record<string, Kind>): void {
  kinds.set(name, methods);
}
