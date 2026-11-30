// What the forwarders tscore build writes for native() call.
import { Stream } from "./events.ts";
import { ask, open } from "./host/requests.ts";
import { log, post } from "./host/send.ts";

/** @internal A call the app answers. */
export function nativeCall(name: string, method: string, args: string): Promise<string> {
  return ask(JSON.stringify({ op: "native", name, method, args }));
}

/** @internal A notice the app needn't answer. */
export function nativeNotice(name: string, method: string, args: string): void {
  post(JSON.stringify({ op: "native", id: 0, name, method, args }));
}

/** @internal A stream the app keeps feeding until it ends it or the core stops it. A failure ends it, with a warning in the log. */
export function nativeStream<T>(
  name: string,
  method: string,
  args: string,
  read: (json: string) => T,
): Stream<T> {
  const stream = new Stream<T>();
  const id = open(
    JSON.stringify({ op: "native", name, method, args, stream: true }),
    (ok, value, more) => {
      try {
        if (!ok) log("warn", `${name}.${method} failed: ${value}`);
        else if (value !== "") stream.push(read(value));
      } finally {
        if (!more) stream.end();
      }
    },
  );
  stream.start(() => post(JSON.stringify({ op: "native.stop", target: id })));
  return stream;
}
