// tscore dev: runs the core in Node for the debug apps, and on every save starts it again there, checks it, runs its tests
// in Vitest and compiles it. With --native, saves reload a compiled core instead.
// tscore dev --core: runs the core in Node with no app, reading calls and writing what it sends as JSON lines.
import { globSync, mkdirSync, realpathSync, watch, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import {
  appNames,
  reachAndroid,
  startApps,
  type AppKind,
  type Apps,
  type Choices,
} from "./apps.ts";
import {
  apiOf,
  apiParts,
  buildAhead,
  buildCore,
  check,
  checkCompiles,
  devPort,
  fail,
  hasScriptc,
  linkAndroidReload,
  linkReload,
  loadProject,
  reloadFolder,
  runningDev,
  sourceDir,
  stage,
  webNames,
  writeDevStage,
  type Project,
} from "./build.ts";
import { reloadAndroid } from "./control.ts";
import type { CoresStart, FromCores, ToCores } from "./cores.ts";
import { describe, type Problem, type Surface } from "./surface.ts";

export type ReloadTarget = "ios-simulator" | "macos" | "android";

/** Folders a save in never changes the core: tscore's own output, and installed packages. */
const ignored = /(^|[\\/])(\.tscore|node_modules)([\\/]|$)/;

/** One save's work: check, test, reload. Each gets a fresh project, so it sees the new text, and may go on using it after. */
type Round = (project: Project, started: number) => Promise<{ after: Promise<void> } | void>;

export async function dev(
  from: string,
  entry: string | undefined,
  native: ReloadTarget | undefined,
  open: AppKind[],
  choices: Choices & { inspect?: boolean | undefined } = {},
): Promise<void> {
  const project = loadProject(from, entry);
  const cores = native ? undefined : startCores(project, choices);
  if (cores) keys(cores.apps, open);
  const round = cores ? nodeRound(cores) : nativeRound(native!);
  await onSaves(
    project,
    () => loadProject(from, entry),
    round,
    () => cores?.saved(),
  );
}

/** Opens the apps the command names, then each one whose key is pressed. */
function keys(apps: Apps, open: AppKind[]) {
  const { stdin } = process;
  for (const kind of open)
    if (apps.kinds.includes(kind)) apps.open(kind);
    else fail(`there's no ${appNames[kind]} app here to open`, "app");
  if (!stdin.isTTY || apps.kinds.length === 0) return;
  const choices = apps.kinds.map((kind) => `${kind[0]} for ${appNames[kind]}`);
  console.log(`Press ${choices.join(", ")}, or q to stop`);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8").on("data", (key: string) => {
    if (key === "q" || key === "\u0003") process.exit(0);
    const kind = apps.kinds.find((each) => each[0] === key);
    if (kind) apps.open(kind);
  });
}

/** Runs a round at start and after each save, one at a time: saves during one make one more. */
async function onSaves(
  first: Project,
  load: () => Project,
  round: Round,
  saved: () => void,
): Promise<never> {
  let project: Project | undefined = first;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const folder = dirname(first.entry);

  async function next() {
    if (running) return void (again = true);
    running = true;
    do {
      again = false;
      let after: Promise<void> | undefined;
      try {
        const started = performance.timeOrigin + performance.now();
        project ??= load();
        ({ after } = (await round(project, started)) ?? {});
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
      }
      const done = project;
      if (after) void after.then(() => done?.dispose());
      else done?.dispose();
      project = undefined;
    } while (again as boolean);
    running = false;
  }

  await next();
  console.log(`Watching ${relative(process.cwd(), folder) || "."}`);
  watch(folder, { recursive: true }, (_, file) => {
    if (!file?.endsWith(".ts") || ignored.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      saved();
      void next();
    }, 10);
  });
  return new Promise(() => {});
}

type Cores = {
  apps: Apps;
  /** Bundles the core and starts it in the running apps. */
  bundle(started?: number): void;
  /** Bundles a save before its check. */
  saved(): void;
  post(message: ToCores): void;
  /** Shows a bundle's failure once the check of the same save found nothing: the check's own words are better. */
  checked(ok: boolean): void;
};

/** Starts the thread that runs the core for each app, and says where it is in .tscore/reload/dev. */
function startCores(
  project: Project,
  { inspect = false, ...choices }: Choices & { inspect?: boolean | undefined },
): Cores {
  const other = runningDev(project);
  if (other) fail(`tscore dev is already running here, as process ${other.pid}`, "dev");
  const worker = new Worker(join(import.meta.dirname, `cores${extname(import.meta.filename)}`), {
    workerData: {
      root: project.root,
      port: devPort(project.name),
      source: sourceDir,
      rolldown: rolldownOf(project),
      webNames: [...webNames],
      inspect,
    } satisfies CoresStart,
  });
  const marker = join(reloadFolder(project), "dev");
  /** The cores' own, which would outlive this one while a debugger holds them. */
  const processes = new Set<number>();
  let last = 0;
  /** Whether the last save's check passed, once it's done. */
  let ok: boolean | undefined;
  let failure: string | undefined;
  const show = () => {
    if (ok && failure !== undefined) console.error(failure);
    if (ok !== undefined) failure = undefined;
  };
  mkdirSync(dirname(marker), { recursive: true });
  worker.on("message", (message: FromCores) => {
    if (message.type === "listening") {
      writeFileSync(marker, `${message.port} ${process.pid}\n`);
      if (apps.kinds.includes("android")) reachAndroid(project.name, message.port);
    } else if (message.type === "outdated") {
      if (apps.outdated(message.app, message.changed)) return;
      const name = message.app.device || message.app.platform;
      console.log(
        `The core's API changed (${message.changed.join(", ")}): build ${name}'s app again to use it.`,
      );
    } else if (message.type === "process")
      processes[message.running ? "add" : "delete"](message.pid);
    else if (message.type === "swapFailed") apps.swapFailed(message.app);
    else if (message.type === "failed" && message.id === last) {
      failure = message.message;
      show();
    }
  });
  worker.on("error", (error) => {
    console.error(error);
    process.exit(1);
  });
  // Left empty rather than removed: builds read it to know whether a stand-in will do.
  process.on("exit", () => {
    writeFileSync(marker, "");
    for (const pid of processes)
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => process.exit(0));
  const post = (message: ToCores) => worker.postMessage(message);
  const apps = startApps(project, choices, post);
  function bundle(started = performance.timeOrigin + performance.now()) {
    failure = undefined;
    post({ type: "bundle", id: ++last, started });
  }
  return {
    apps,
    post,
    bundle,
    saved() {
      ok = undefined;
      bundle();
    },
    checked(passed) {
      ok = passed;
      // After what the thread sent while the check held this one.
      setImmediate(show);
    },
  };
}

/**
 * A save with the core in Node. The apps reload from the save's own bundle, made with the last check's entry, so they wait
 * for neither this check nor its tests; a save that changes the entry bundles once more.
 */
function nodeRound(cores: Cores): Round {
  let compiling: Promise<void> | undefined;
  let told = false;
  let warned = "";
  let bundled = false;
  return async (project, started) => {
    let surface: Surface;
    try {
      surface = check(project, true);
    } catch (error) {
      cores.checked(false);
      throw error;
    }
    if (writeDevStage(project, surface) || !bundled) cores.bundle(started);
    bundled = true;
    cores.checked(true);
    cores.post({
      type: "api",
      parts: apiParts(surface),
      budgets: Object.fromEntries(
        surface.functions.flatMap((fn) => (fn.budget === null ? [] : [[fn.name, fn.budget]])),
      ),
    });
    await test(project, surface);
    if (!hasScriptc()) {
      if (!told)
        console.log("Not checked as native code: tscore setup builds the compiler that does it.");
      told = true;
      return;
    }
    // What scriptc refuses shows here, some seconds after the save, and holds nothing up.
    if (compiling) return;
    const after = checkCompiles(project, surface)
      .then((warnings) => {
        const text = shownWarnings(warnings);
        if (text !== "" && text !== warned) console.error(text);
        warned = text;
      })
      .catch((error: Error) => console.error(`As native code: ${error.message}`))
      .finally(() => (compiling = undefined));
    compiling = after;
    return { after };
  };
}

/** The warnings in the app's own files, and how many more its packages have. */
function shownWarnings(warnings: Problem[]): string {
  const own = warnings.filter((problem) => !problem.file.includes("/node_modules/"));
  const others = warnings.length - own.length;
  return [
    ...(own.length > 0 ? [describe(own, "warning")] : []),
    ...(others > 0
      ? [`${others} warning${others > 1 ? "s" : ""} in packages: tscore check lists them`]
      : []),
  ].join("\n");
}

/** A save with --native: the compiled core reloads, unless its API changed. */
function nativeRound(target: ReloadTarget): Round {
  let last: string | undefined;
  return async (project) => {
    last = await checkAndReload(project, target, last);
  };
}

/** The check, the tests, then the reload unless the API changed. Returns the API it saw. */
async function checkAndReload(
  project: Project,
  reload: ReloadTarget,
  last: string | undefined,
): Promise<string> {
  const started = performance.now();
  const ahead = buildAhead(project, reload);
  let surface: Surface;
  try {
    surface = check(project);
  } catch (error) {
    await ahead?.stop();
    throw error;
  }
  console.log(`Checked in ${Math.round(performance.now() - started)} ms`);
  const shape = apiOf(surface);
  if (last !== undefined && shape !== last) {
    console.log(
      "The core's API changed: build the app again to use it. Saves reload again once it's running.",
    );
    await ahead?.stop();
    await test(project, surface);
    return shape;
  }
  // The tests run beside the build, so a reload waits only for scriptc.
  const reloaded = (async () => {
    const archive =
      (await ahead?.take(project, surface)) ??
      (await buildCore(project, surface, [reload], true))[0]!;
    if (reload !== "android") await linkReload(project, surface, archive, reload);
    else if (
      !(await reloadAndroid(project, await linkAndroidReload(project, archive), apiOf(surface)))
    )
      return console.log(
        "The running app was built against another API: build it again to reload into it.",
      );
    console.log(`Reloaded in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  })().catch(async (error) => {
    await ahead?.stop();
    console.error(error instanceof Error ? error.message : String(error));
  });
  await Promise.all([test(project, surface), reloaded]);
  return shape;
}

/** Runs the core's *.test.ts files in Vitest, with the Node host answering its I/O. */
async function test(project: Project, surface: Surface): Promise<void> {
  const folder = dirname(project.entry);
  const files = globSync("**/*.test.ts", {
    cwd: folder,
    exclude: (file) => ignored.test(file),
  }).map((file) => join(folder, file));
  if (files.length === 0) return;
  // Tells native() which methods are streams and notices, so a test answers each in its shape.
  const natives = join(project.root, ".tscore", "test", "natives.ts");
  mkdirSync(dirname(natives), { recursive: true });
  const kinds = surface.natives.map(
    (native) =>
      `describeNative(${JSON.stringify(native.id)}, ${JSON.stringify(Object.fromEntries(native.methods.map((method) => [method.name, method.kind])))});`,
  );
  writeFileSync(
    natives,
    `// Generated by tscore. Do not edit.\nimport { describeNative } from "tscore";\n${kinds.join("\n")}\n`,
  );
  const { startVitest } = await vitest(project);
  const run = await startVitest("test", files, {
    root: project.root,
    watch: false,
    setupFiles: [join(sourceDir, "testing.ts"), natives],
  });
  await run.close();
}

/** The app's own rolldown: Vite's, or the one its Vite+ brings. */
function rolldownOf(project: Project): string {
  const app = createRequire(join(project.root, "package.json"));
  for (const resolve of [
    () => app.resolve("vite/rolldown"),
    () => createRequire(realpathSync(app.resolve("vite-plus"))).resolve("vite/rolldown"),
  ])
    try {
      return pathToFileURL(resolve()).href;
    } catch {}
  return fail(
    "tscore dev bundles the core with Vite+: add vite-plus to the app's devDependencies",
    "setup",
  );
}

/** The app's own Vitest, from its Vite+: tscore has no copy of its own, so an app's packages share one tscore. */
async function vitest(project: Project): Promise<typeof import("vite-plus/test/node")> {
  try {
    return await import(
      pathToFileURL(
        createRequire(join(project.root, "package.json")).resolve("vite-plus/test/node"),
      ).href
    );
  } catch {
    return fail(
      "tscore dev runs the core's tests and tscore dev --core in Vite+: add vite-plus to the app's devDependencies",
      "setup",
    );
  }
}

/** Runs the staged core in this process through Vite, with the Node host and the core's own grants. */
export async function devCore(from: string, entry: string | undefined): Promise<void> {
  const project = loadProject(from, entry);
  const surface = check(project, true);
  const staged = stage(project, surface, true);
  const write = (value: object) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const { createViteServer } = await vitest(project);
  const server = await createViteServer({
    root: project.root,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  const { startNodeHost } = (await server.ssrLoadModule(
    join(sourceDir, "node.ts"),
  )) as typeof import("../src/node.ts");
  let receive: (json: string) => void = () => {};
  const host = startNodeHost({
    grants: surface.grants.map((grant) => grant.text),
    storage: join(project.root, ".tscore", "node"),
    receive: (json) => receive(json),
    onMessage: (message) => {
      if (message.op === "reply") return;
      if (message.op === "fail") return write({ fail: message.error });
      if (message.op === "log") return write({ log: message.level, message: message.message });
      write({ [message.op]: message.name, value: JSON.parse(message.value ?? "null") });
    },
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
