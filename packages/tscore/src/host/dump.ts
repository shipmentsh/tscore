// What tscore state shows: the core's values, its busy and failed actions, and the requests it waits on.
import { CoreError } from "./errors.ts";
import { waiting } from "./requests.ts";
import { sent } from "./send.ts";
import { calls, models, type Served } from "./serve.ts";

let hidden = new Set<string>();
let kept: string[] = [];

export function describe(privateNames: string[], keptNames: string[]): void {
  hidden = new Set(privateNames);
  kept = keptNames;
}

/** One structured dump of what the core holds and waits on. With a name (or model.name), that value in full. */
export function stateDump(args: string): string {
  const named = (JSON.parse(args) as string[])[0];
  if (named !== undefined) return JSON.stringify(oneValue(named));
  const actions: Record<string, unknown>[] = [];
  const failures: Record<string, unknown> = {};
  busy(calls, "", actions, failures);
  const opened: Record<string, unknown> = {};
  for (const [id, model] of models) {
    opened[`${id} ${model.name}`] = valuesOf(id);
    busy(model.served, `${id}.`, actions, failures);
  }
  return JSON.stringify({
    values: valuesOf(0),
    models: opened,
    actions,
    failures,
    waiting: waitingNow(),
    kept,
  });
}

function oneValue(named: string): unknown {
  const dot = named.indexOf(".");
  const modelID = dot < 0 ? 0 : Number(named.slice(0, dot));
  const name = named.slice(dot + 1);
  const json = sent.get(modelID)?.get(name);
  if (json === undefined)
    throw new CoreError(
      "invalid",
      `The core has no value named ${named}; name a state, or model.value such as 1.view`,
    );
  return shown(json, true, keyOf(modelID, name), named);
}

function valuesOf(model: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const jsons = sent.get(model);
  if (jsons !== undefined)
    for (const [name, json] of jsons)
      out[name] = shown(json, false, keyOf(model, name), model === 0 ? name : `${model}.${name}`);
  return out;
}

/** A value's name as private lists it: model.value for a screen model's. */
function keyOf(model: number, name: string): string {
  return model === 0 ? name : `${models.get(model)?.name ?? ""}.${name}`;
}

/** A value as tscore state shows it: hidden when private, and cut short when it's long, unless it's asked for. */
function shown(json: string, full: boolean, key: string, label: string): unknown {
  if (hidden.has(key)) return "(private)";
  if (full || json.length <= 2048) return JSON.parse(json);
  return { bytes: json.length, starts: json.slice(0, 120), more: `tscore state ${label}` };
}

/** Adds the actions that are running or queued, and the last failure of each. */
function busy(
  served: Map<string, Served>,
  prefix: string,
  actions: Record<string, unknown>[],
  failures: Record<string, unknown>,
): void {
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
}

function waitingNow(): Record<string, unknown>[] {
  const now = Date.now();
  const requests: Record<string, unknown>[] = [];
  for (const request of waiting.values())
    requests.push(waitingOn(request.message, request.sent, now));
  return requests;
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
