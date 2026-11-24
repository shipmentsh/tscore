// tscore dev's apps: builds one with Xcode or Gradle, opens it on the simulator, the Mac or an Android device, and builds
// and opens it again when a change needs it.
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { androidSdk, fail, run, which, type Project } from "./build.ts";
import { adb, adbOn, androidDevices, devicesIn } from "./control.ts";
import type { App, ToCores } from "./cores.ts";
import { changesIn, errorLines, followBodies, patch, readSwift, type SwiftFile } from "./swap.ts";

export type AppKind = "ios" | "mac" | "android";

/** What of an app to build: an Xcode scheme, and an Android variant. Without one, the first that fits. */
export type Choices = { scheme?: string | undefined; variant?: string | undefined };

export const appNames: Record<AppKind, string> = {
  ios: "the iPhone simulator",
  mac: "the Mac",
  android: "Android",
};

/** An app tscore dev opened. */
type Open = {
  kind: AppKind;
  /** The Swift files it was built from, to see what a save changed. */
  files: Map<string, SwiftFile>;
  /** Where its patches go, when its views can be swapped. */
  swap: { folder: string; resources: string } | undefined;
  /** The Android app, once it's been built. */
  android: AndroidApp | undefined;
  /** The Gradle that swaps what's saved, and when the first save it hasn't swapped was. */
  gradle: { stop(): Promise<void> } | undefined;
  swapping: number | undefined;
  /** Files saved since it was last built or swapped. */
  saved: Map<string, number>;
  /** When the last build started reading its source. */
  builtFrom: number;
  /** What each file said when it was last looked at. */
  texts: Map<string, string>;
  /** Whether it's to be built whatever was saved, now or, when that failed, at the next save. */
  asked: boolean;
  behind: boolean;
  busy: boolean;
  patches: number;
};

export type Apps = {
  /** The apps this project has that this system can build. */
  kinds: AppKind[];
  open(kind: AppKind): void;
  /** Builds an app again, if tscore dev opened it, and says whether it did. */
  outdated(app: App, changed: string[]): boolean;
  /** A library that didn't load. */
  swapFailed(app: App): void;
};

type Built = {
  app: string;
  device: string | undefined;
  /** The swiftc command of each module that's in it. */
  swiftc: string[][];
};

type AndroidApp = {
  id: string;
  variant: string;
  /** Whether its functions can be swapped: its own module uses the tscore plugin. */
  swaps: boolean;
};

/** Lets tscore dev swap a function's body while the app runs, and reach its private names. */
const swapFlags =
  "OTHER_SWIFT_FLAGS=$(inherited) -Xfrontend -enable-implicit-dynamic -Xfrontend -enable-private-imports";

function appsOf(project: Project): AppKind[] {
  const apple = process.platform === "darwin" && xcodeProject(project) !== undefined;
  return [
    ...(apple ? (["ios", "mac"] as const) : []),
    ...(existsSync(join(project.root, "android", "app")) ? (["android"] as const) : []),
  ];
}

/** Where an app's own source is, for tscore dev to watch. */
function sourceFolder(project: Project, kind: AppKind): string {
  return realpathSync(
    kind === "android" ? join(project.root, "android") : dirname(xcodeProject(project)!),
  );
}

/** Builds and opens apps, and on a save of their source swaps what changed, or builds and opens them again. */
export function startApps(
  project: Project,
  choices: Choices,
  post: (message: Extract<ToCores, { type: "swap" | "built" }>) => void,
): Apps {
  const opened = new Map<AppKind, Open>();
  const isOpen = (app: App) =>
    [...opened.values()].find((open) =>
      open.kind === "android" ? app.platform === "android" : open.swap?.resources === app.resources,
    );

  function rebuild(app: App) {
    const open = isOpen(app);
    if (!open) return false;
    open.asked = true;
    void work(open);
    return true;
  }

  async function work(open: Open) {
    if (open.busy) return;
    open.busy = true;
    while (open.asked || open.saved.size > 0) {
      const started = Math.min(Date.now(), ...open.saved.values());
      const saved = [...open.saved.keys()].filter((path) => since(path, open.builtFrom));
      open.saved.clear();
      if (!open.asked && saved.length === 0) continue;
      try {
        open.behind ||= open.asked;
        open.asked = false;
        const why = open.behind ? "" : await swapSaved(open, saved, started);
        if (why === undefined) continue;
        if (why) console.log(`${why}: building for ${appNames[open.kind]} again`);
        await buildAndOpen(open, started);
        open.behind = false;
      } catch (error) {
        // The app that's open is still the one built before, so a later save may swap into it.
        console.error(error instanceof Error ? error.message : String(error));
      }
    }
    open.busy = false;
  }

  /** Swaps what the saved files changed, or says why the app has to be built. */
  async function swapSaved(open: Open, saved: string[], started: number) {
    if (open.kind === "android") return swapAndroid(open, saved, started);
    const { swap: into } = open;
    if (!into) return `${basename(saved[0]!)} changed`;
    const changed: SwiftFile[] = [];
    for (const path of saved) {
      const file = open.files.get(path);
      // A file written beside another and moved over it comes and goes.
      if (!file && !existsSync(path)) continue;
      if (!file || !existsSync(path)) return `${basename(path)} changed`;
      const text = readFileSync(path, "utf8");
      if (text === open.texts.get(path)) continue;
      open.texts.set(path, text);
      const now = await readSwift(path, text, file.swiftc);
      if ("errors" in now) return console.error(now.errors);
      const same = JSON.stringify([...now.members]) === JSON.stringify([...file.now.members]);
      if (same && now.rest === file.now.rest) continue;
      file.now = now;
      const why = changesIn(file);
      if (why) return why;
      changed.push(file);
    }
    if (changed.length === 0) return;
    const number = ++open.patches;
    const made = await Promise.all(
      modulesOf(changed).map((module) => patch(module, into.folder, number)),
    );
    for (const each of made)
      // Xcode says what's wrong in the app's own terms, or builds what a patch can't hold.
      if ("errors" in each)
        return `${changed.map(({ file }) => basename(file)).join(", ")} can't be swapped`;
      else {
        const line = JSON.stringify({ op: "swap", path: putIn(into.resources, each.library) });
        post({ type: "swap", into: into.resources, line, all: false, started });
      }
  }

  async function swapAndroid(open: Open, saved: string[], started: number) {
    const changed = saved.filter((path) => {
      const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      if (text === open.texts.get(path)) return false;
      if (text !== undefined) open.texts.set(path, text);
      return true;
    });
    if (changed.length === 0) return;
    const other = changed.find(
      (path) => !open.android?.swaps || !path.endsWith(".kt") || !existsSync(path),
    );
    if (other) return `${basename(other)} changed`;
    // Its Gradle sees the save too.
    open.swapping ??= started;
  }

  /** What Gradle made of the saves since it last did. */
  function gradleMade(open: Open, { id, variant }: AndroidApp, errors: string) {
    const started = open.swapping ?? Date.now();
    open.swapping = undefined;
    if (errors) return console.error(errors);
    const made = JSON.parse(
      readFileSync(join(project.root, ".tscore", "android", variant, "swap.json"), "utf8"),
    ) as { same?: true; why?: string; dex: string; classes: unknown[]; reset: number[] };
    if (made.same) return;
    if (made.why) {
      console.log(made.why);
      open.asked = true;
      return void work(open);
    }
    const { dex: data, classes, reset } = made;
    const line = JSON.stringify({ op: "swap", data, classes, reset });
    post({ type: "swap", into: id, line, all: true, started });
  }

  async function buildAndOpen(open: Open, started: number) {
    if (open.behind) console.log(`Building for ${appNames[open.kind]}`);
    const folder = join(project.root, ".tscore", "xcode", open.kind);
    const patches = join(folder, "patches");
    // What's saved from here on isn't in this build for sure.
    open.builtFrom = Date.now();
    await open.gradle?.stop();
    open.gradle = undefined;
    open.swapping = undefined;
    open.texts = new Map(
      sourceFiles(project, open.kind).map((file) => [file, readFileSync(file, "utf8")]),
    );
    if (open.kind === "android") {
      const app = await buildAndroid(project, choices.variant ?? open.android?.variant);
      open.android = app;
      post({ type: "built", into: app.id });
      await launchAndroid(app.id);
      if (app.swaps)
        open.gradle = watchGradle(project, app.variant, (errors) => gradleMade(open, app, errors));
    } else {
      const built = await buildApple(project, open.kind, folder, choices.scheme);
      open.files.clear();
      open.patches = 0;
      open.swap = await prepareSwaps(open, built, patches);
      if (built.device) {
        const id = await bundleId(built.app);
        await simctl("install", built.device, built.app);
        if (open.swap)
          open.swap.resources = (await simctl("get_app_container", built.device, id, "app")).trim();
        await simctl("launch", "--terminate-running-process", built.device, id);
      } else {
        await quit(built.app);
        await tool(["open", "-n", built.app]);
      }
    }
    console.log(
      `Opened on ${appNames[open.kind]} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
  }

  return {
    kinds: appsOf(project),
    open(kind) {
      let open = opened.get(kind);
      if (!open) {
        open = {
          kind,
          files: new Map(),
          swap: undefined,
          android: undefined,
          gradle: undefined,
          swapping: undefined,
          saved: new Map(),
          builtFrom: 0,
          texts: new Map(),
          asked: true,
          behind: false,
          busy: false,
          patches: 0,
        };
        opened.set(kind, open);
        watchSource(project, open, () => void work(open!));
      }
      open.asked = true;
      void work(open);
    },
    outdated(app, changed) {
      const rebuilding = rebuild(app);
      if (rebuilding) console.log(`The core's API changed (${changed.join(", ")})`);
      return rebuilding;
    },
    swapFailed: rebuild,
  };
}

function watchSource(project: Project, open: Open, changed: () => void) {
  const folder = sourceFolder(project, open.kind);
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(folder, { recursive: true }, (_, name) => {
    if (
      !name ||
      notSource.test(name) ||
      !source[open.kind === "android" ? "gradle" : "xcode"].test(name)
    )
      return;
    open.saved.set(join(folder, name), Date.now());
    clearTimeout(timer);
    timer = setTimeout(changed, 20);
  });
}

/** Whether a file was written since, or is gone: the watch also tells of earlier writes. */
function since(path: string, time: number): boolean {
  const file = statSync(path, { throwIfNoEntry: false });
  return !file || Math.max(file.mtimeMs, file.ctimeMs) >= time;
}

/** What an app is built from. */
const source = {
  xcode:
    /\.(swift|[mch]|mm|cpp|hpp|metal|plist|entitlements|xcconfig|xcstrings|strings|stringsdict|pbxproj|storyboard|xib|ttf|otf|png|jpe?g|heic|svg|pdf|mp3|m4a|wav|caf)$|\.(xcassets|xcdatamodeld|icon)[\\/]|[\\/][^\\/]+\.json$/,
  gradle:
    /(^|[\\/])src[\\/].*\.(kt|java|aidl|[ch]|cpp|hpp|xml|json|png|jpe?g|webp|svg|ttf|otf|mp3|m4a|ogg|wav)$|\.gradle(\.kts)?$|\.versions\.toml$|(^|[\\/])(gradle\.properties|google-services\.json)$/,
};

/** What builds and editors write beside it. */
const notSource =
  /(^|[\\/])(Generated|build|DerivedData|xcuserdata|node_modules|\.(build|cxx|git|gradle|idea|kotlin|swiftpm|tscore))([\\/]|$)/;

function sourceFiles(project: Project, kind: AppKind): string[] {
  const folder = sourceFolder(project, kind);
  return globSync(kind === "android" ? "**/src/**/*.{kt,java,xml}" : "**/*.swift", {
    cwd: folder,
    exclude: (file) => notSource.test(file),
  }).map((file) => join(folder, file));
}

/** Reads the files the app was built from, and puts a library in it that has every view follow swaps. */
async function prepareSwaps(open: Open, { app, swiftc }: Built, folder: string) {
  for (const command of swiftc) {
    const list = command.find((word) => word.startsWith("@") && word.endsWith(".SwiftFileList"));
    const sources = (list ? shellWords(readFileSync(list.slice(1), "utf8")) : [])
      .filter((file) => existsSync(file))
      .map((file) => realpathSync(file))
      .filter((file) => open.texts.has(file));
    await Promise.all(
      sources.map(async (file) => {
        const built = await readSwift(file, open.texts.get(file)!, command);
        if (!("errors" in built))
          open.files.set(file, { file, swiftc: command, built, now: built, replaced: new Set() });
      }),
    );
  }
  if (open.files.size === 0) return undefined;
  const contents = join(app, "Contents", "Resources");
  const resources = existsSync(join(app, "Contents")) ? contents : app;
  for (const last of [folder, join(resources, "tscore")])
    rmSync(last, { recursive: true, force: true });
  for (const file of open.files.values()) followBodies(file);
  const views = [...open.files.values()].filter((file) => file.replaced.size > 0);
  await Promise.all(
    modulesOf(views).map(async (module) => {
      let files = module;
      while (files.length > 0) {
        const made = await patch(files, folder, 0);
        if ("library" in made) return putIn(resources, made.library);
        // A file whose views can't follow is left as it was built.
        if (made.files.length === 0) break;
        files = files.filter(({ file }) => !made.files.includes(file));
      }
    }),
  );
  return { folder, resources };
}

/** The files, with each module's apart. */
function modulesOf(files: SwiftFile[]): SwiftFile[][] {
  return [...new Set(files.map(({ swiftc }) => swiftc))].map((module) =>
    files.filter(({ swiftc }) => swiftc === module),
  );
}

/** Puts a library where the app loads them from. */
function putIn(resources: string, library: string): string {
  const path = join(resources, "tscore", basename(library));
  mkdirSync(dirname(path), { recursive: true });
  cpSync(library, path);
  return path;
}

async function quit(app: string) {
  const running = `${app}/Contents/MacOS/`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const signal of ["-TERM", "-KILL"]) {
    if ((await run(["pkill", signal, "-f", running])).code !== 0) return;
    for (let waited = 0; waited < 2000; waited += 50) {
      await sleep(50);
      if ((await run(["pgrep", "-f", running])).code !== 0) return;
    }
  }
}

function xcodeProject(project: Project): string | undefined {
  for (const folder of ["apple", "ios", "macos", "."])
    for (const kind of ["xcworkspace", "xcodeproj"]) {
      const found = globSync(`*.${kind}`, { cwd: join(project.root, folder) })[0];
      if (found) return join(project.root, folder, found);
    }
}

async function buildApple(
  project: Project,
  kind: AppKind,
  folder: string,
  chosen: string | undefined,
): Promise<Built> {
  const device = kind === "ios" ? await simulator() : undefined;
  const path = xcodeProject(project)!;
  const name = basename(path).replace(/\.\w+$/, "");
  const args = (scheme: string) => [
    "xcodebuild",
    path.endsWith("xcworkspace") ? "-workspace" : "-project",
    path,
    "-scheme",
    scheme,
    "-configuration",
    "Debug",
    "-destination",
    device ? `platform=iOS Simulator,id=${device}` : `platform=macOS,arch=${process.arch}`,
    "-derivedDataPath",
    folder,
    swapFlags,
    // A hardened Mac app loads only code its own team signed, and a swapped view isn't.
    ...(device ? [] : ["ENABLE_HARDENED_RUNTIME=NO"]),
    "build",
  ];
  let scheme = chosen ?? name;
  let { code, output, stdout } = await run(args(scheme));
  if (code !== 0 && !chosen && /does not contain a scheme/.test(output)) {
    const { stdout: listed } = await run([
      "xcodebuild",
      "-list",
      "-json",
      ...args(scheme).slice(1, 3),
    ]);
    const list = JSON.parse(listed) as Record<string, { schemes?: string[] }>;
    const first = (list.project ?? list.workspace)?.schemes?.[0];
    if (first) ({ code, output, stdout } = await run(args((scheme = first))));
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "build.log"), output);
  if (code !== 0) {
    const errors = firstOf(errorLines(output)) || /^xcodebuild: error: .*/m.exec(output)?.[0];
    fail(errors || `xcodebuild failed: see ${join(folder, "build.log")}`, "app");
  }
  const products = join(folder, "Build", "Products", device ? "Debug-iphonesimulator" : "Debug");
  const apps = globSync("*.app", { cwd: products });
  const app = apps.length > 1 ? await productOf(args(scheme)) : apps[0];
  if (!app) fail(`xcodebuild made no app in ${products}`, "app");
  return {
    app: join(products, app),
    device,
    swiftc: swiftcOf(folder, stdout, basename(app, ".app"), products),
  };
}

/** The app a scheme builds, when there are more. */
async function productOf(build: string[]): Promise<string | undefined> {
  const { stdout } = await run([...build.slice(0, -1), "-showBuildSettings", "-json"]);
  const targets = JSON.parse(stdout) as { buildSettings: Record<string, string> }[];
  return targets
    .map(({ buildSettings }) => buildSettings.FULL_PRODUCT_NAME)
    .find((product) => product?.endsWith(".app"));
}

/**
 * The swiftc commands of the app's own module and of the packages linked into it, from the build's log. A module this build
 * didn't compile keeps its last one.
 */
function swiftcOf(folder: string, log: string, app: string, products: string): string[][] {
  const file = join(folder, "swiftc.json");
  const modules = new Map<string, string[]>(
    existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as [string, string[]][]) : [],
  );
  for (const line of log.split("\n")) {
    const name = /\bbuiltin-SwiftDriver -- \S+swiftc (?:.* )?-module-name (\S+) /.exec(line)?.[1];
    if (name) modules.set(name, shellWords(line.slice(line.indexOf(" -- ") + 4)));
  }
  writeFileSync(file, JSON.stringify([...modules]));
  const own = app.replace(/[^A-Za-z0-9]/g, "_");
  return [...modules]
    .filter(([name]) => name === own || existsSync(join(products, `${name}.o`)))
    .map(([, words]) => words);
}

/** A command line as Xcode logs it: words with spaces escaped by backslashes. */
function shellWords(line: string): string[] {
  return [...line.matchAll(/(?:\\.|[^\s\\])+/g)].map(([word]) => word.replace(/\\(.)/g, "$1"));
}

/** The first errors: the rest often come from those. */
function firstOf(errors: string[]): string {
  const more = errors.length - 10;
  return [...errors.slice(0, 10), ...(more > 0 ? [`and ${more} more errors`] : [])].join("\n");
}

async function bundleId(app: string): Promise<string> {
  const plist = join(app, "Info.plist");
  return (await tool(["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", plist])).trim();
}

/** The simulator to open on: a booted iPhone, else the one booted last, which this boots. */
async function simulator(): Promise<string> {
  type Device = { udid: string; name: string; state: string; lastBootedAt?: string };
  const list = JSON.parse(await simctl("list", "devices", "available", "-j")) as {
    devices: Record<string, Device[]>;
  };
  const devices = Object.entries(list.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, all]) => all);
  const phones = devices.filter((device) => device.name.includes("iPhone"));
  const booted = [...phones, ...devices].find((device) => device.state === "Booted");
  if (booted) return booted.udid;
  const last = phones
    .sort((a, b) => (a.lastBootedAt ?? "").localeCompare(b.lastBootedAt ?? ""))
    .at(-1);
  if (!last) return fail("there's no iPhone simulator: add one in Xcode's Devices window", "app");
  console.log(`Starting ${last.name}`);
  await simctl("boot", last.udid);
  await tool(["open", "-a", "Simulator"]);
  await simctl("bootstatus", last.udid);
  return last.udid;
}

const simctl = (...args: string[]) => tool(["xcrun", "simctl", ...args]);

async function tool(command: string[], cwd?: string): Promise<string> {
  const { code, output, stdout } = await run(command, cwd === undefined ? {} : { cwd });
  if (code !== 0) fail(`${basename(command[0]!)} ${command[1]} failed:\n${output}`, "app");
  return stdout;
}

async function buildAndroid(project: Project, chosen: string | undefined): Promise<AndroidApp> {
  if ((await androidDevices()).length === 0) await startEmulator();
  const { folder, gradle } = gradleIn(project);
  let variant = chosen ?? "debug";
  let swaps = true;
  const build = () => {
    const tasks = ["install", ...(swaps ? ["tscoreBuilt"] : [])];
    return run(
      [gradle, "-q", "-Ptscore.swap=true", ...tasks.map((task) => `:app:${task}${named(variant)}`)],
      { cwd: folder },
    );
  };
  let { code, output } = await build();
  const flavor = /task 'installDebug' .*?'install(\w+Debug)'/s.exec(output)?.[1];
  if (code !== 0 && !chosen && flavor) {
    variant = flavor[0]!.toLowerCase() + flavor.slice(1);
    console.log(`Building ${variant}: --variant builds another`);
    ({ code, output } = await build());
  }
  if (code !== 0 && /task 'tscoreBuilt\w+' not found/.test(output)) {
    swaps = false;
    ({ code, output } = await build());
  }
  if (code !== 0) fail(gradleErrors(output) || output, "app");
  for (const file of globSync("app/build/outputs/apk/**/output-metadata.json", { cwd: folder })) {
    const made = JSON.parse(readFileSync(join(folder, file), "utf8")) as {
      applicationId: string;
      variantName: string;
    };
    if (made.variantName === variant) return { id: made.applicationId, variant, swaps };
  }
  return fail(`Gradle made no ${variant} app in ${join(folder, "app", "build")}`, "app");
}

/** A variant as its tasks name it. */
const named = (variant: string) => variant[0]!.toUpperCase() + variant.slice(1);

const gradleIn = (project: Project) => {
  const folder = join(project.root, "android");
  return { folder, gradle: join(folder, process.platform === "win32" ? "gradlew.bat" : "gradlew") };
};

/** Keeps Gradle running, and says each time it has swapped what was saved, or what stopped it. */
function watchGradle(project: Project, variant: string, made: (errors: string) => void) {
  const { folder, gradle } = gradleIn(project);
  const args = [
    "-q",
    "--continuous",
    "-Dorg.gradle.continuous.quietperiod=10",
    "-Ptscore.swap=watch",
    `:app:tscoreSwap${named(variant)}`,
  ];
  // Gradle doesn't end with what started it, so the shell ends it once this process is gone.
  const child =
    process.platform === "win32"
      ? spawn(gradle, args, { cwd: folder, shell: true })
      : spawn("sh", ["-c", '"$@" & cat > /dev/null; kill $!; wait', "sh", gradle, ...args], {
          cwd: folder,
        });
  const ended = new Promise<void>((resolve) => child.on("close", () => resolve()));
  child.on("error", () => {});
  let output = "";
  let first = true;
  const read = (data: Buffer) => {
    output += data.toString();
    if (!output.includes("Waiting for changes to input files")) return;
    const errors = gradleErrors(output);
    if (!first) made(errors);
    first = false;
    output = "";
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  return {
    stop() {
      if (process.platform === "win32") child.kill();
      child.stdin.end();
      return ended;
    },
  };
}

function gradleErrors(output: string): string {
  if (!output.includes("FAILURE: ")) return "";
  const errors = output.split("\n").filter((line) => /^(e: |ERROR: |\S.*: error: )/.test(line));
  return firstOf(errors) || output;
}

async function launchAndroid(id: string) {
  const start = `monkey -p ${id} -c android.intent.category.LAUNCHER 1`;
  const started = await Promise.allSettled(
    (await androidDevices()).map(async (device) => {
      await tool([...adbOn(device), "shell", "am", "force-stop", id]);
      await tool([...adbOn(device), "shell", ...start.split(" ")]);
    }),
  );
  // Gradle skips a device that's too old for the app.
  const failed = started.find((each) => each.status === "rejected");
  if (failed && !started.some((each) => each.status === "fulfilled")) throw failed.reason;
}

/** Gives each Android device a socket that reaches this port, as it comes: the app's side of adb reverse. */
export function reachAndroid(name: string, port: number) {
  let command: string;
  try {
    command = adb();
  } catch {
    return;
  }
  const child = spawn(command, ["track-devices"], { stdio: ["ignore", "pipe", "ignore"] });
  process.on("exit", () => child.kill());
  child.on("error", () => {});
  let reached = new Set<string>();
  let received = "";
  // Each change is the whole list, after its length in hex.
  child.stdout.setEncoding("utf8").on("data", (data: string) => {
    received += data;
    while (received.length >= 4) {
      const end = 4 + Number.parseInt(received.slice(0, 4), 16);
      if (!(received.length >= end)) break;
      const now = new Set(devicesIn(received.slice(4, end)));
      received = received.slice(end);
      for (const device of now) if (!reached.has(device)) reach(device);
      reached = now;
    }
  });
  function reach(device: string) {
    const socket = `localabstract:tscore-dev-${name}`;
    void run([command, "-s", device, "reverse", socket, `tcp:${port}`]);
  }
}

async function startEmulator() {
  const emulator =
    which("emulator") ??
    which("emulator", join(androidSdk(), "emulator")) ??
    fail("no Android device is connected, and there's no emulator to start", "app");
  const avd = (await run([emulator, "-list-avds"])).stdout.trim().split("\n").at(-1);
  if (!avd) return fail("no Android device is connected: start one in Android Studio", "app");
  console.log(`Starting ${avd}`);
  spawn(emulator, ["-avd", avd], { detached: true, stdio: "ignore" }).unref();
  for (let waited = 0; waited < 180; waited++) {
    await sleep(1000);
    const [device] = await androidDevices();
    if (!device) continue;
    const { stdout } = await run([...adbOn(device), "shell", "getprop", "sys.boot_completed"]);
    if (stdout.trim() === "1") return;
  }
  fail(`${avd} hasn't started in 3 minutes`, "app");
}
