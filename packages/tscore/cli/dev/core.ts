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
  write({ [message.op]: message.name, value: JSON.parse(message.value ?? "null") });
}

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
  write({
    ready: project.className,
    functions: surface.functions.map(
      (fn) => `${fn.name}(${fn.params.map((param) => param.name).join(", ")})`,
    ),
  });
  const calls: Promise<unknown>[] = [];
  for await (const line of createInterface({ input: process.stdin }))
    if (line.trim() !== "") calls.push(call(line));
  await Promise.all(calls);
  await server.close();

  async function call(line: string) {
    let request: { call?: unknown; args?: unknown };
    try {
      request = JSON.parse(line);
    } catch {
      return write({ error: 'Type a call as JSON, like {"call": "greet", "args": ["Ada"]}' });
    }
    const { call: name, args = [] } = request;
    if (typeof name !== "string" || !Array.isArray(args))
      return write({ error: 'A call is {"call": "<function>", "args": [...]}, args optional' });
    // A failed call is already written, as the host's fail.
    const reply = await host.call(name, args).catch(() => null);
    if (reply !== null) write({ reply: name, value: JSON.parse(reply) });
  }
}
