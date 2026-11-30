// The core's only way out: send() a JSON message to the host, which answers through receive().
declare function send(message: string): void;

/** The last JSON sent for each state, by model (0 for the core's own), for tscore state. */
export const sent = new Map<number, Map<string, string>>();

export function post(message: string): void {
  send(message);
}

/** A line for the platform's log. */
export function log(level: "debug" | "info" | "warn" | "error", message: string): void {
  send(JSON.stringify({ op: "log", level, message }));
}

/** Sends a changed value or an event to the app, and remembers a value's JSON for tscore state. Names are identifiers, so they need no escaping. */
export function sendValue(
  op: "state" | "event",
  model: number,
  name: string,
  value: string,
  echo: number,
): void {
  if (op === "state") remember(model, name, value);
  let message = `{"op":"${op}","name":"${name}","value":${JSON.stringify(value)}`;
  if (model !== 0) message += `,"model":${model}`;
  if (echo > 0) message += `,"echo":${echo}`;
  send(`${message}}`);
}

function remember(model: number, name: string, value: string): void {
  let values = sent.get(model);
  if (values === undefined) {
    values = new Map<string, string>();
    sent.set(model, values);
  }
  values.set(name, value);
}
