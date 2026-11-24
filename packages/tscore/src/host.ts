// The core's only way out: send() a JSON message to the host, which answers through receive().
declare function send(message: string): void;

type Incoming = {
  id: number;
  call?: string;
  open?: string;
  model?: number;
  args?: string;
  ok?: boolean;
  value?: string;
  more?: boolean;
  restore?: Record<string, string>;
  input?: string;
  seq?: number;
  release?: number;
  active?: boolean;
  online?: boolean;
};
type Answer = (ok: boolean, value: string, more: boolean) => void;
type Setter = (json: string, echo: number) => void;
export type Call = (args: string) => Promise<string>;

/**
 * What happens when an action is called again before its last call finished: latest (a newer call's answer wins and
 * the older call fails as cancelled), queue (one at a time, in order) or parallel (all at once).
 */
export type Calls = "latest" | "queue" | "parallel";

/** One part of a screen model: a value to watch, an input to set, or an action to run. */
export type Part = {
  name: string;
  watch: ((listener: (json: string, echo: number) => void) => () => void) | null;
  set: Setter | null;
  run: Call | null;
  calls: Calls;
  events: boolean;
};

export type CoreFailure = { name: string; message: string; code: string; stack: string };

type Served = {
  run: Call;
  calls: Calls;
  replay: boolean;
  started: number;
  tail: Promise<void>;
  running: number;
  queued: number;
  failure: CoreFailure | null;
};
type Model = {
  name: string;
  inputs: Map<string, Setter>;
  served: Map<string, Served>;
  stops: (() => void)[];
};

const answers = new Map<number, Answer>();
/** Requests the host hasn't answered yet, for tscore state: each one's message and when it went. */
const waiting = new Map<number, { message: string; sent: number }>();
const calls = new Map<string, Served>();
const inputs = new Map<string, Setter>();
/** Open screen models, by the id the app picked. */
const models = new Map<number, Model>();
const restorers = new Map<string, (json: string) => void>();
const tasks = new Map<string, () => Promise<void>>();
const openers = new Map<string, (id: number, args: string) => void>();
let onSystem: ((active: boolean | null, online: boolean | null) => void) | null = null;
let lastID = 0;
/** The last JSON sent for each state, by model (0 for the core's own), for tscore state. */
const sent = new Map<number, Map<string, string>>();
let hidden = new Set<string>();
let kept: string[] = [];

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
  if (op === "state") {
    let values = sent.get(model);
    if (values === undefined) {
      values = new Map<string, string>();
      sent.set(model, values);
    }
    values.set(name, value);
  }
  let message = `{"op":"${op}","name":"${name}","value":${JSON.stringify(value)}`;
  if (model !== 0) message += `,"model":${model}`;
  if (echo > 0) message += `,"echo":${echo}`;
  send(`${message}}`);
}

export function describe(privateNames: string[], keptNames: string[]): void {
  hidden = new Set(privateNames);
  kept = keptNames;
}

/** What a waiting request is, read from its message only when tscore state asks. */
function waitingOn(message: string, sentAt: number, now: number): Record<string, unknown> {
  const request = JSON.parse(message) as {
    op: string;
    name?: string;
    method?: string;
    url?: string;
    path?: string;
    ms?: number;
  };
  const op = request.op;
  if (op === "timer")
    return { op, dueInMs: Math.max(0, Math.round(sentAt + (request.ms ?? 0) - now)) };
  const what =
    op === "native"
      ? `${request.name ?? ""}.${request.method ?? ""}`
      : (request.url ?? request.path ?? request.name ?? "");
  return { op, what, forMs: now - sentAt };
}

/** One structured dump of what the core holds and waits on. With a name (or model.name), that value in full. */
function stateDump(args: string): string {
  const named = (JSON.parse(args) as string[])[0];
  const shown = (name: string, json: string): unknown => {
    if (hidden.has(name)) return "(private)";
    if (named !== undefined || json.length <= 2048) return JSON.parse(json);
    return { bytes: json.length, starts: json.slice(0, 120), more: `tscore state ${name}` };
  };
  if (named !== undefined) {
    const dot = named.indexOf(".");
    const name = named.slice(dot + 1);
    const json = sent.get(dot < 0 ? 0 : Number(named.slice(0, dot)))?.get(name);
    if (json === undefined)
      throw new CoreError(
        "invalid",
        `The core has no value named ${named}; name a state, or model.value such as 1.view`,
      );
    return JSON.stringify(shown(name, json));
  }
  const values = (model: number): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const jsons = sent.get(model);
    if (jsons !== undefined) for (const [name, json] of jsons) out[name] = shown(name, json);
    return out;
  };
  const actions: Record<string, unknown>[] = [];
  const failures: Record<string, unknown> = {};
  const list = (served: Map<string, Served>, prefix: string) => {
    for (const [name, call] of served) {
      if (call.running > 0 || call.queued > 0)
        actions.push({
          name: prefix + name,
          calls: call.calls,
          running: call.running,
          queued: call.queued,
        });
      if (call.failure !== null)
        failures[prefix + name] = { code: call.failure.code, message: call.failure.message };
    }
  };
  list(calls, "");
  const opened: Record<string, unknown> = {};
  for (const [id, model] of models) {
    opened[`${id} ${model.name}`] = values(id);
    list(model.served, `${id}.`);
  }
  const now = Date.now();
  const requests: Record<string, unknown>[] = [];
  for (const request of waiting.values())
    requests.push(waitingOn(request.message, request.sent, now));
  return JSON.stringify({
    values: values(0),
    models: opened,
    actions,
    failures,
    waiting: requests,
    kept,
  });
}

export function nextID(): number {
  lastID = lastID + 1;
  return lastID;
}

/** Sends a request that the host answers once. The message is a JSON object without its id. */
export function ask(message: string): Promise<string> {
  const id = nextID();
  return new Promise<string>((resolve, reject) => {
    answers.set(id, (ok, value) => {
      answers.delete(id);
      waiting.delete(id);
      if (ok) resolve(value);
      else reject(hostError(value));
    });
    request(id, message);
  });
}

/** Sends a request the host keeps answering until it says there's no more. It's waiting only until its first answer. */
export function open(message: string, answer: Answer): number {
  const id = nextID();
  answers.set(id, (ok, value, more) => {
    waiting.delete(id);
    if (!more) answers.delete(id);
    answer(ok, value, more);
  });
  request(id, message);
  return id;
}

function request(id: number, message: string): void {
  waiting.set(id, { message, sent: Date.now() });
  send(`{"id":${id},${message.slice(1)}`);
}

/** Stops listening for a request's answers. */
export function forget(id: number): void {
  answers.delete(id);
  waiting.delete(id);
}

function served(run: Call, mode: Calls, replay: boolean): Served {
  return {
    run,
    calls: mode,
    replay,
    started: 0,
    tail: Promise.resolve(),
    running: 0,
    queued: 0,
    failure: null,
  };
}

export function serveCall(name: string, run: Call, mode: Calls, replay: boolean): void {
  calls.set(name, served(run, mode, replay));
}

export function serveInput(name: string, set: Setter): void {
  inputs.set(name, set);
}

/** A screen model the app opened, with its parts and what stops its values. */
export function serveModel(id: number, name: string, parts: Part[], stops: (() => void)[]): void {
  const model: Model = {
    name,
    inputs: new Map<string, Setter>(),
    served: new Map<string, Served>(),
    stops,
  };
  for (const part of parts) {
    const set = part.set;
    const run = part.run;
    if (set !== null) model.inputs.set(part.name, set);
    if (run !== null) model.served.set(part.name, served(run, part.calls, false));
  }
  models.set(id, model);
}

/** A screen model's opener. The app picks the model's id, so it can make the model at once and send inputs to it. */
export function serveOpen(name: string, open: (id: number, args: string) => void): void {
  openers.set(name, open);
}

/** A dev reload gives the new core the old one's state values. One that no longer fits its type is skipped. */
export function serveRestore(name: string, restore: (json: string) => void): void {
  restorers.set(name, restore);
}

export function serveSystem(
  handle: (active: boolean | null, online: boolean | null) => void,
): void {
  onSystem = handle;
}

export function serveBackground(name: string, run: () => Promise<void>): void {
  tasks.set(name, run);
}

function restore(values: Record<string, string>): void {
  for (const [name, json] of Object.entries(values)) {
    const restorer = restorers.get(name);
    if (restorer === undefined) continue;
    try {
      restorer(json);
    } catch {
      log("info", `${name} wasn't kept across the reload: its type changed`);
    }
  }
}

export function failure(error: unknown): CoreFailure {
  if (error instanceof Error) {
    const code = error instanceof CoreError ? error.code : "error";
    return { name: error.name, message: error.message, code, stack: error.stack ?? "" };
  }
  return { name: "Error", message: String(error), code: "error", stack: "" };
}

/** An error with a code from the fixed set (offline, timeout, refused, invalid, cancelled, error) or the app's own. */
export class CoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CoreError";
    this.code = code;
  }
}

/** A failed answer's {code, message}, or its text as the message when a host sent something else. */
function hostError(value: string): CoreError {
  try {
    const parsed = JSON.parse(value) as { code: string; message: string };
    return new CoreError(parsed.code, parsed.message);
  } catch {
    return new CoreError("error", value);
  }
}

/** Runs a call in its mode. A latest call that a newer one overtook fails as cancelled; queued calls wait their turn. */
async function perform(served: Served, args: string): Promise<string> {
  if (served.calls === "queue") {
    const before = served.tail;
    let done = () => {};
    served.tail = new Promise<void>((resolve) => {
      done = resolve;
    });
    served.queued = served.queued + 1;
    try {
      await before;
      served.queued = served.queued - 1;
      served.running = served.running + 1;
      return await served.run(args);
    } finally {
      served.running = served.running - 1;
      done();
    }
  }
  served.started = served.started + 1;
  const mine = served.started;
  served.running = served.running + 1;
  try {
    const value = await served.run(args);
    if (served.calls === "latest" && mine !== served.started)
      throw new CoreError("cancelled", "A newer call replaced this one");
    return value;
  } finally {
    served.running = served.running - 1;
  }
}

async function reply(
  id: number,
  work: () => Promise<string>,
  served: Served | null,
): Promise<void> {
  try {
    const value = await work();
    if (served !== null) served.failure = null;
    if (served !== null && served.replay)
      send(JSON.stringify({ op: "reply", id, value, replay: true }));
    else send(JSON.stringify({ op: "reply", id, value }));
  } catch (error) {
    const failed = failure(error);
    if (served !== null && failed.code !== "cancelled") served.failure = failed;
    send(JSON.stringify({ op: "fail", id, error: failed }));
  }
}

function call(id: number, name: string, modelID: number, args: string): Promise<void> {
  if (name === "tscore.state") return reply(id, async () => stateDump(args), null);
  if (name === "tscore.background") {
    return reply(
      id,
      async () => {
        const task = (JSON.parse(args) as string[])[0] ?? "";
        const run = tasks.get(task);
        if (run === undefined)
          throw new CoreError(
            "invalid",
            `The core has no background task named ${task}; add one with background("${task}", ...)`,
          );
        await run();
        return "null";
      },
      null,
    );
  }
  const model = models.get(modelID);
  const target = modelID === 0 ? calls.get(name) : model?.served.get(name);
  if (target === undefined) {
    const missing =
      modelID === 0
        ? `The core has no function named ${name}`
        : model === undefined
          ? `Screen model ${modelID} isn't open`
          : `${model.name} has no action named ${name}`;
    return reply(
      id,
      async () => {
        throw new CoreError("invalid", missing);
      },
      null,
    );
  }
  return reply(id, () => perform(target, args), target);
}

function setInput(modelID: number, name: string, value: string, seq: number): void {
  const set = modelID === 0 ? inputs.get(name) : models.get(modelID)?.inputs.get(name);
  if (set === undefined) return log("error", `${name} isn't an input the app can set`);
  try {
    set(value, seq);
  } catch (error) {
    log("error", `${name} couldn't be set: ${failure(error).message}`);
  }
}

function openModel(name: string, id: number, args: string): void {
  const open = openers.get(name);
  try {
    if (open === undefined)
      throw new CoreError("invalid", `The core has no screen model named ${name}`);
    if (id <= 0 || models.has(id))
      throw new CoreError("invalid", `${name} can't open as model ${id}: the id is taken`);
    open(id, args);
  } catch (error) {
    if (!models.has(id)) sent.delete(id);
    log("error", `${name} couldn't open: ${failure(error).message}`);
  }
}

function release(modelID: number): void {
  const model = models.get(modelID);
  if (model === undefined) return;
  models.delete(modelID);
  sent.delete(modelID);
  for (const stop of model.stops) stop();
}

/** The host calls this with each message: a call, an input, a release, news from the device, or an answer to a request. */
export function receive(json: string): void {
  try {
    dispatch(JSON.parse(json) as Incoming);
  } catch (error) {
    const failed = failure(error);
    log(
      "error",
      `Uncaught ${failed.stack !== "" ? failed.stack : `${failed.name}: ${failed.message}`}`,
    );
  }
}

function dispatch(message: Incoming): void {
  const name = message.call;
  if (name !== undefined) {
    void call(message.id, name, message.model ?? 0, message.args ?? "[]");
    return;
  }
  const opened = message.open;
  if (opened !== undefined) return openModel(opened, message.model ?? 0, message.args ?? "[]");
  const input = message.input;
  if (input !== undefined)
    return setInput(message.model ?? 0, input, message.value ?? "null", message.seq ?? 0);
  const released = message.release;
  if (released !== undefined) return release(released);
  if (message.active !== undefined || message.online !== undefined) {
    if (onSystem !== null) onSystem(message.active ?? null, message.online ?? null);
    return;
  }
  if (message.id === 0) return restore(message.restore ?? {});
  const answer = answers.get(message.id);
  if (answer !== undefined) answer(message.ok === true, message.value ?? "", message.more === true);
}
