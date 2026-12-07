import { stateDump } from "./dump.ts";
import { CoreError, failure } from "./errors.ts";
import { post } from "./send.ts";
import { calls, models, tasks, type Served } from "./serve.ts";

let control: string | null = null;

export function controlWith(token: string): void {
  control = token;
}

/** Answers a call from the host: tscore's own, or one the core serves, run in its mode. */
export function call(id: number, name: string, modelID: number, args: string): Promise<void> {
  if (name === "tscore.control") return controlled(id, args);
  if (name === "tscore.state") return reply(id, async () => stateDump(args), null);
  if (name === "tscore.background") return reply(id, () => runBackground(args), null);
  const target = modelID === 0 ? calls.get(name) : models.get(modelID)?.served.get(name);
  if (target === undefined) return fail(id, new CoreError("invalid", notServed(name, modelID)));
  return reply(id, () => perform(target, args), target);
}

/** tscore state and tscore call, as a debug build's control port or tscore dev passes them on: the line they sent,
 * which runs only with the token tscore wrote for this project. */
function controlled(id: number, args: string): Promise<void> {
  let asked: {
    call?: string;
    args?: string;
    model?: number;
    token?: string;
  };
  try {
    const line = (JSON.parse(args) as string[])[0] ?? "{}";
    asked = JSON.parse(line) as typeof asked;
  } catch (error) {
    return fail(id, new CoreError("invalid", `Control message isn't JSON: ${String(error)}`));
  }
  if (control === null || asked.token !== control) {
    const why =
      control === null
        ? "Only a debug build answers tscore state and tscore call"
        : "The token doesn't match .tscore/control-token: build the app again";
    return fail(id, new CoreError("refused", why));
  }
  return call(id, asked.call ?? "", asked.model ?? 0, asked.args ?? "[]");
}

function fail(id: number, error: CoreError): Promise<void> {
  return reply(
    id,
    async () => {
      throw error;
    },
    null,
  );
}

function notServed(name: string, modelID: number): string {
  if (modelID === 0) return `The core has no function named ${name}`;
  const model = models.get(modelID);
  if (model === undefined) return `Screen model ${modelID} isn't open`;
  return `${model.name} has no action named ${name}`;
}

async function runBackground(args: string): Promise<string> {
  const task = (JSON.parse(args) as string[])[0] ?? "";
  const run = tasks.get(task);
  if (run === undefined)
    throw new CoreError(
      "invalid",
      `The core has no background task named ${task}; add one with background("${task}", ...)`,
    );
  await run();
  return "null";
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
      post(JSON.stringify({ op: "reply", id, value, replay: true }));
    else post(JSON.stringify({ op: "reply", id, value }));
  } catch (error) {
    const failed = failure(error);
    if (served !== null && failed.code !== "cancelled") served.failure = failed;
    post(JSON.stringify({ op: "fail", id, error: failed }));
  }
}

function perform(served: Served, args: string): Promise<string> {
  return served.calls === "queue" ? inTurn(served, args) : atOnce(served, args);
}

/** Waits for the calls before it, so they run one at a time, in order. */
async function inTurn(served: Served, args: string): Promise<string> {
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

/** Runs at once. A latest call that a newer one overtook fails as cancelled. */
async function atOnce(served: Served, args: string): Promise<string> {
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
