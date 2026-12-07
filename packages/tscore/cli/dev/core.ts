// tscore dev --core: runs the core in Node with no app, reading calls and writing what it sends as JSON lines.
import { join } from "node:path";
import { createInterface } from "node:readline";

import type { CoreMessage } from "../../src/node.ts";
import { check } from "../build/check.ts";
import { loadProject } from "../build/project.ts";
import { stage } from "../build/stage/index.ts";
import { sourceDir } from "../files.ts";
import { vitest } from "./vite-plus.ts";

const write = (value: object) => process.stdout.write(`${JSON.stringify(value)}\n`);

/** What the core sends, but replies, which its calls write. */
function shown(message: CoreMessage) {
  if (message.op === "reply") return;
  if (message.op === "fail") return write({ fail: message.error });
  if (message.op === "log") return write({ log: message.level, message: message.message });
  const model = message.model === undefined ? {} : { model: message.model };
  write({ [message.op]: message.name, value: JSON.parse(message.value ?? "null"), ...model });
}

const usage =
  'Each line is one of {"call": "addNote", "args": ["Oat milk"]}, {"input": "search", "value": "oat"}, {"open": "searchScreen", "args": []}, {"release": 1} or {"system": {"online": false}}';

/** Runs the staged core in this process through Vite, with the Node host and the core's own grants. */
export async function devCore(from: string, entry: string | undefined): Promise<void> {
  const project = loadProject(from, entry);
  const surface = check(project, true);
  const staged = stage(project, surface, true);
  const { createViteServer } = await vitest(project);
  const server = await createViteServer({
    root: project.root,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    // Packages compiled from their TypeScript are staged by their "scriptc" export, as the app bundles them.
    resolve: { conditions: ["scriptc", "module", "import", "default"] },
    ssr: { noExternal: true, resolve: { conditions: ["scriptc", "module", "import", "default"] } },
  });
  const { startNodeHost } = (await server.ssrLoadModule(
    join(sourceDir, "node.ts"),
  )) as typeof import("../../src/node.ts");
  let receive: (json: string) => void = () => {};
  const host = startNodeHost({
    grants: surface.grants.map((grant) => grant.text),
    storage: join(project.root, ".tscore", "node"),
    receive: (json) => receive(json),
    onMessage: shown,
  });
  ({ receive } = (await server.ssrLoadModule(join(staged, "entry.ts"))) as {
    receive: (json: string) => void;
  });
  const signature = (fn: { name: string; params: { name: string }[] }) =>
    `${fn.name}(${fn.params.map((param) => param.name).join(", ")})`;
  write({
    ready: project.className,
    functions: surface.functions.map(signature),
    ...(surface.models.length > 0 ? { models: surface.models.map(signature) } : {}),
  });
  // Each call is waited for before the next line, so piped lines see what the ones before did.
  const started: Promise<unknown>[] = [];
  for await (const line of createInterface({ input: process.stdin }))
    if (line.trim() !== "") await handle(line);
  await Promise.all(started);
  await server.close();

  /** Does what a line asks. Gives the call to wait for, if any. */
  function handle(line: string): Promise<unknown> | void {
    let request: Record<string, unknown> | null;
    try {
      request = JSON.parse(line);
    } catch {
      return void write({ error: usage });
    }
    if (typeof request !== "object" || request === null) return void write({ error: usage });
    const { args = [], model } = request;
    if (!Array.isArray(args) || (model !== undefined && typeof model !== "number"))
      return void write({ error: usage });
    if (typeof request.call === "string") {
      const running = call(request.call, args, model);
      if (request.wait !== false) return running;
      return void started.push(running);
    }
    if (typeof request.input === "string")
      return host.setInput(request.input, request.value, model ?? 0);
    if (typeof request.open === "string") {
      if (!surface.models.some((each) => each.name === request.open))
        return void write({ error: `The core has no screen model named ${request.open}` });
      return void write({ opened: request.open, model: host.open(request.open, args) });
    }
    if (typeof request.release === "number") return host.release(request.release);
    const system = request.system as { active?: unknown; online?: unknown } | undefined;
    if (typeof system === "object" && system !== null) {
      const { active, online } = system;
      if (typeof active === "boolean") host.system({ active });
      if (typeof online === "boolean") host.system({ online });
      return;
    }
    write({ error: usage });
  }

  async function call(name: string, args: unknown[], model: number | undefined) {
    // A failed call is already written, as the host's fail.
    const asked = model === undefined ? host.call(name, args) : host.callModel(model, name, args);
    const reply = await asked.catch(() => null);
    const at = model === undefined ? {} : { model };
    if (reply !== null) write({ reply: name, value: JSON.parse(reply), ...at });
  }
}
