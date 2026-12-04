import { call } from "./call.ts";
import { databaseChanged } from "./changes.ts";
import { CoreError, failure } from "./errors.ts";
import { answered } from "./requests.ts";
import { log, sent } from "./send.ts";
import { inputs, models, openers, restorers, systemChanged, type SystemNews } from "./serve.ts";

type Incoming = SystemNews & {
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
  changed?: string;
};

/** The host calls this with each message: a call, an input, a release, news from the device, a database another tab wrote, or an answer to a request. */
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
  const database = message.changed;
  if (database !== undefined) return databaseChanged(database);
  if (message.id === -1) return systemChanged({ ...message });
  if (message.id === 0) return restore(message.restore ?? {});
  answered(message.id, message.ok === true, message.value ?? "", message.more === true);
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
