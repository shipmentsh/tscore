// Checks a core, stages it for scriptc, compiles it per target and writes each platform's API.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { csharpFile } from "./csharp.ts";
import {
  devTscore,
  dllFile,
  entryFile,
  header,
  identifier,
  jniFile,
  jniReloadFile,
  moduleMap,
  nativesFile,
  nodeFile,
  profile,
  standInFile,
} from "./generate.ts";
import { kotlinFile } from "./kotlin.ts";
import { rustFile } from "./rust.ts";
import {
  describe,
  nativeCalls,
  readSurface,
  SurfaceError,
  type Problem,
  type Surface,
  type TypeRef,
} from "./surface.ts";
import { swiftFile } from "./swift.ts";
import {
  createProgram,
  isCallExpression,
  isExportSpecifier,
  isIdentifier,
  isImportSpecifier,
  isMethodDeclaration,
  isNewExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignature,
  isQualifiedName,
  optionsOf,
  position,
  ts,
} from "./syntax.ts";

/** A core's app: its package root, its entry, the names its native code uses, its compiler options, and its TypeScript program, made when first read. */
export type Project = {
  root: string;
  entry: string;
  name: string;
  className: string;
  module: string;
  options: ts.CompilerOptions;
  program: ts.Program;
  dispose(): void;
};

export type Target = "macos" | "ios" | "ios-simulator" | "android" | "windows" | "linux";

export const allTargets: Target[] = [
  "macos",
  "ios",
  "ios-simulator",
  "android",
  "windows",
  "linux",
];

/** The target this system builds for itself. */
export const hostTarget: Target =
  process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "macos";

/** scriptc's cross-compiling targets; the rest build for the system scriptc runs on. */
const scriptcTargets: Partial<Record<Target, string>> = {
  ios: "aarch64-apple-ios",
  "ios-simulator": "aarch64-apple-ios-simulator",
  android: "aarch64-linux-android",
};

const runtimes: Record<Target, string> = {
  macos: "darwin-arm64",
  ios: "ios-arm64",
  "ios-simulator": "ios-simulator-arm64",
  android: "android-arm64",
  windows: "win32-x64-msvc",
  linux: `linux-${process.arch}-gnu`,
};

/** Names the web gives every script, which the core gets from tscore/web instead of from scriptc. */
export const webNames = new Set([
  "fetch",
  "Headers",
  "Request",
  "Response",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "WebSocket",
  "Event",
  "MessageEvent",
  "CloseEvent",
  "console",
  "crypto",
  "performance",
]);

/** The web names packages get from tscore/web. Their console stays scriptc's own, which takes calls of any shape. */
const packageNames = new Set([...webNames].filter((name) => name !== "console"));

/** tscore's runtime, as the app's build compiles it. */
export const sourceDir = realpathSync(join(import.meta.dirname, "..", "src"));

/** tscore/web's file, which the core's imports of it reach too. */
const webModule = join(sourceDir, "web.ts").split(sep).join("/");

/** Problems at lines of the core: the checker's, the surface's and scriptc's. */
export class BuildError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(describe(problems));
    this.problems = problems;
  }
}

/** A failure outside the core's lines: a bad flag, a missing tool, a link step. id names it in --json output. */
export class ToolError extends Error {
  readonly id: string;
  constructor(message: string, id: string) {
    super(message);
    this.id = id;
  }
}

export function fail(message: string, id = "build"): never {
  throw new ToolError(message, id);
}

/** Where tscore setup builds the pinned, patched scriptc. */
export const installedScriptc = join(homedir(), ".tscore", "scriptc-0.4.16");

export function loadProject(from: string, entryPath?: string): Project {
  let root = resolve(from);
  while (!existsSync(join(root, "package.json"))) {
    if (dirname(root) === root)
      fail(
        `no package.json in ${from} or above it: run tscore in an app's folder, or make one with npm create tscore`,
        "project",
      );
    root = dirname(root);
  }
  const entry = resolve(root, entryPath ?? join("core", "index.ts"));
  if (!existsSync(entry))
    fail(`no core at ${entry}: pass its path, or put it at core/index.ts`, "project");
  const name = nameOf(join(root, "package.json"));
  const className = `${name.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase())}Core`;
  const options = compilerOptions(root);
  let program: ts.Program | undefined;
  return {
    root,
    entry,
    name,
    className,
    module: `${className}C`,
    options,
    get program() {
      return (program ??= createProgram(root, entry, options));
    },
    dispose: () => program?.dispose(),
  };
}

/** The package's name as C, Swift and Kotlin can spell it: @scope/my-app is my_app. */
function nameOf(manifest: string): string {
  let pkg: { name?: string };
  try {
    pkg = JSON.parse(readFileSync(manifest, "utf8"));
  } catch (error) {
    return fail(`${manifest} isn't JSON: ${(error as Error).message}`, "project");
  }
  const name = (pkg.name ?? "core")
    .replace(/^@[^/]+\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(name))
    fail(
      `${manifest}'s name has to start with a letter: it names the core's C symbols and classes`,
      "project",
    );
  return name;
}

/** The tsconfig.json at the root or above it, with what the checker and the stage need. */
function compilerOptions(root: string): ts.CompilerOptions {
  let config: string | undefined;
  for (let folder = root; !config; folder = dirname(folder)) {
    if (existsSync(join(folder, "tsconfig.json"))) config = join(folder, "tsconfig.json");
    if (dirname(folder) === folder) break;
  }
  const options = optionsOf(config);
  // Symlinks kept, so a workspace package's files stay under node_modules, where the stage puts them too. A package's
  // "scriptc" export is the one scriptc compiles, so it's the one checked and staged.
  return {
    ...options,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    preserveSymlinks: true,
    allowImportingTsExtensions: true,
    customConditions: [...(options.customConditions ?? []), "scriptc"],
  };
}

/**
 * The core's surface, with its eval calls and the surface's problems at their .ts lines. Its type errors are scriptc's to
 * report as it compiles the core, so only commands that don't compile pass types to check them here. When the surface
 * can't be read, the type errors come instead, as they're usually why.
 */
export function check(project: Project, types = false): Surface {
  const problems = [...(types ? typeErrors(project.program) : []), ...evalCalls(project.program)];
  if (problems.length > 0) throw new BuildError(problems);
  try {
    return readSurface(project.program, project.entry);
  } catch (error) {
    const errors = types ? [] : typeErrors(project.program);
    if (errors.length > 0) throw new BuildError(errors);
    if (error instanceof SurfaceError) throw new BuildError(error.problems);
    throw error;
  }
}

/** The app's own type errors. A package's source names things only its staged copy gets, such as process. */
function typeErrors(program: ts.Program): Problem[] {
  const own = ts
    .getPreEmitDiagnostics(program)
    .filter((diagnostic) => !diagnostic.fileName?.includes("/node_modules/"));
  return own.map((diagnostic): Problem => {
    const message = ts.flattenDiagnosticMessageText(diagnostic, "\n");
    const id = `TS${diagnostic.code}`;
    const file =
      diagnostic.fileName === undefined ? undefined : program.getSourceFile(diagnostic.fileName);
    if (!file)
      return { file: diagnostic.fileName ?? "tsconfig.json", line: 1, column: 1, message, id };
    const { line, character } = ts.getLineAndCharacterOfPosition(file, diagnostic.pos);
    return { file: file.fileName, line: line + 1, column: character + 1, message, id };
  });
}

/**
 * eval, Function and new Function in the app's own files: scriptc compiles them to throw EvalError, since a compiled
 * core has no engine to run source. Packages keep them, as zod does to test whether it may generate code.
 */
function evalCalls(program: ts.Program): Problem[] {
  const checker = program.getTypeChecker();
  const problems: Problem[] = [];
  const visit = (node: ts.Node) => {
    if (
      !(isCallExpression(node) || isNewExpression(node)) ||
      !isIdentifier(node.expression) ||
      (node.expression.text !== "eval" && node.expression.text !== "Function")
    )
      return;
    const global = checker
      .getSymbolAtLocation(node.expression)
      ?.declarations.every((declaration) => ts.getSourceFileOfNode(declaration).isDeclarationFile);
    if (global)
      problems.push({
        ...position(node),
        id: "core-eval",
        message: `${node.expression.text} runs source at run time, which a compiled core can't: it throws EvalError`,
        fix: "write the code it would run as a function of the core",
      });
  };
  for (const file of program.getSourceFiles())
    if (!file.isDeclarationFile && !file.fileName.includes("/node_modules/"))
      ts.walkPreorder(file, visit);
  return problems;
}

/** Every file the core is compiled from, for a build system to watch. */
export function sourcesOf(project: Project): string[] {
  return project.program
    .getSourceFiles()
    .filter((file) => !file.isDeclarationFile)
    .map((file) => file.fileName);
}

/** Compiles the core for each target. Returns each target's archive, and prints the lines that throw if they run. */
export async function buildCore(
  project: Project,
  surface: Surface,
  targets: Target[],
  dev: boolean,
): Promise<string[]> {
  return shown(await compileAll(project, surface, targets, dev));
}

/** Whether a debug build for the target gets a stand-in: its core runs in tscore dev, which is running, or is all there is. */
export function standsIn(project: Project, target: Target, dev: boolean): boolean {
  // A phone can't reach tscore dev, so its core is compiled.
  return dev && target !== "ios" && (runningDev(project) !== undefined || !hasScriptc());
}

/** An app build's core for one target: compiled, or a stand-in, which takes a tenth of a second. Returns its archive. */
export async function buildAppCore(
  project: Project,
  surface: Surface,
  target: Target,
  dev: boolean,
): Promise<string> {
  if (!standsIn(project, target, dev))
    return (await buildCore(project, surface, [target], dev))[0]!;
  const out = archiveOf(project, target, true);
  const source = join(dirname(out), "standin.c");
  const object = join(dirname(out), target === "windows" ? "standin.obj" : "standin.o");
  write(source, standInFile(project.name));
  const tool = async (command: string[]) => {
    const { code, output } = await run(command);
    if (code !== 0) fail(`building the stand-in core failed:\n${output}`, "link");
  };
  const compile = ["-c", source, "-I", writeHeader(project), "-o", object];
  rmSync(out, { force: true });
  if (target === "windows") {
    await tool([msvc("cl"), "/nologo", "/c", `/I${writeHeader(project)}`, `/Fo:${object}`, source]);
    await tool([msvc("lib"), "/nologo", `/OUT:${out}`, object]);
  } else if (target === "android") {
    await tool([ndkTool("clang"), "--target=aarch64-linux-android26", "-fPIC", ...compile]);
    await tool([ndkTool("llvm-ar"), "rcs", out, object]);
  } else if (target === "linux") {
    await tool(["cc", "-fPIC", ...compile]);
    await tool(["ar", "rcs", out, object]);
  } else {
    const [sdk, triple] = appleTargets[target];
    await tool(["xcrun", "--sdk", sdk, "clang", "-target", triple, ...compile]);
    await tool(["xcrun", "--sdk", sdk, "ar", "rcs", out, object]);
  }
  return out;
}

/** The SDK and triple a debug app's core is built for. */
const appleTargets = {
  macos: ["macosx", "arm64-apple-macos14.0"],
  "ios-simulator": ["iphonesimulator", "arm64-apple-ios17.0-simulator"],
  ios: ["iphoneos", "arm64-apple-ios17.0"],
} as const;

function archiveOf(project: Project, target: Target, dev: boolean): string {
  return join(
    project.root,
    ".tscore",
    `${target}-${dev ? "dev" : "release"}`,
    target === "windows" ? `${project.name}.lib` : `lib${project.name}.a`,
  );
}

function shown({ archives, warnings }: Built): string[] {
  if (warnings.length > 0) console.error(describe(warnings, "warning"));
  return archives;
}

type Built = { archives: string[]; warnings: Problem[] };

/** A dev build of a save, started before its check. */
export type Ahead = {
  /** The archive, when the check staged what the build did; otherwise the build is stopped, and nothing comes. */
  take(project: Project, surface: Surface): Promise<string | null>;
  stop(): Promise<void>;
};

/**
 * Starts a save's dev build at once: the last stage, with each saved file's new text and the imports its old text took.
 * The check takes a tenth of a second, and nearly always stages the same. Nothing starts without a stage to begin from, or
 * when the save may change what's staged around it.
 */
export function buildAhead(project: Project, target: Target): Ahead | undefined {
  if (lastStage === undefined) return;
  const ahead = { ...lastStage, files: new Map(lastStage.files) };
  try {
    for (const [path, source] of ahead.sources) {
      // The check's text has no byte order mark.
      const text = readFileSync(source.file, "utf8").replace(/^\uFEFF/, "");
      if (text === source.text) continue;
      if (source.suffix === undefined) return;
      ahead.files.set(path, text + source.suffix);
    }
  } catch {
    return;
  }
  const lock = lockOf(project);
  if (!takeLock(lock)) return;
  const stopped = new AbortController();
  const built = (async () => {
    try {
      writeStage(ahead);
      return await compileIn(project, ahead.dir, [target], true, stopped.signal);
    } finally {
      rmSync(lock, { force: true });
    }
  })();
  built.catch(() => {});
  const stop = async () => {
    stopped.abort();
    await built.catch(() => {});
  };
  return {
    stop,
    async take(checked, surface) {
      const stage = stageOf(checked, surface, true);
      if (!sameStage(stage, ahead)) {
        await stop();
        return null;
      }
      lastStage = stage;
      return shown(await built)[0]!;
    },
  };
}

/**
 * What scriptc refuses in the core, found by a dev build for this system, and its warnings: the lines it compiled to
 * throws instead, which fail only if they run (mostly in packages' JavaScript), and the ones that can behave differently
 * from Node. Its coverage command judges a program as an executable, which may run packages in Node or refuse what a
 * library takes, so only a library build is exact.
 */
export async function checkCompiles(project: Project, surface: Surface): Promise<Problem[]> {
  // Beside the app's own archive, which may be a stand-in.
  const out = join(
    project.root,
    ".tscore",
    "check",
    basename(archiveOf(project, hostTarget, true)),
  );
  return withStage(
    project,
    surface,
    true,
    async (dir) => (await compile(project, dir, hostTarget, true, out)).warnings,
  );
}

function compileAll(project: Project, surface: Surface, targets: Target[], dev: boolean) {
  return withStage(project, surface, dev, (dir) => compileIn(project, dir, targets, dev));
}

async function compileIn(
  project: Project,
  dir: string,
  targets: Target[],
  dev: boolean,
  signal?: AbortSignal,
): Promise<Built> {
  const archives: string[] = [];
  const warnings = new Map<string, Problem>();
  for (const target of targets) {
    const out = archiveOf(project, target, dev);
    const built = await compile(project, dir, target, dev, out, signal);
    archives.push(built.archive);
    for (const problem of built.warnings)
      warnings.set(`${problem.file}:${problem.line}:${problem.column}`, problem);
  }
  return { archives, warnings: [...warnings.values()] };
}

/** Runs fn on a fresh stage of the core, one at a time per project: Xcode, Gradle and tscore dev building at once
 * would otherwise overwrite each other's staged files. */
async function withStage<T>(
  project: Project,
  surface: Surface,
  dev: boolean,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const lock = lockOf(project);
  for (let waited = 0; !takeLock(lock); waited += 100) {
    if (waited === 2000)
      console.error(`waiting for another tscore build of ${project.name} to finish`);
    await sleep(100);
  }
  try {
    return await fn(stage(project, surface, dev));
  } finally {
    rmSync(lock, { force: true });
  }
}

function lockOf(project: Project): string {
  mkdirSync(join(project.root, ".tscore"), { recursive: true });
  return join(project.root, ".tscore", "lock");
}

/** Takes the lock file, or clears it when the build that held it is gone. */
function takeLock(lock: string): boolean {
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch {}
  try {
    const holder = Number(readFileSync(lock, "utf8"));
    if (holder > 0) process.kill(holder, 0);
    else if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(lock, { force: true });
  }
  return false;
}

/** What scriptc compiles: its files' text by path, the folders it links, and the core's own file behind each staged one. */
type Stage = {
  dir: string;
  files: Map<string, string>;
  links: Map<string, string>;
  /** suffix is the imports added after the text, or nothing when the text itself was changed. */
  sources: Map<string, { file: string; text: string; suffix: string | undefined }>;
};

/** The dev stage this process made last, which the next save builds from. */
let lastStage: Stage | undefined;

/** Stages the core in .tscore/stage. Returns the folder. */
export function stage(project: Project, surface: Surface, dev: boolean): string {
  const staged = stageOf(project, surface, dev);
  writeStage(staged);
  lastStage = dev ? staged : undefined;
  return staged.dir;
}

/** Writes what changed and removes what's gone: rewriting every file slows the build that follows by a quarter. */
export function writeStage(staged: Pick<Stage, "dir" | "files" | "links">) {
  const { dir, files, links } = staged;
  if (existsSync(dir)) clear(dir);
  // One folder at a time: a recursive readdir follows links, into packages that aren't the stage's to clear.
  function clear(folder: string) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) clear(path);
      else if (!(entry.isSymbolicLink() ? links : files).has(relative(dir, path))) rmSync(path);
    }
  }
  for (const [path, text] of files) write(join(dir, path), text);
  for (const [path, folder] of links) {
    const link = join(dir, path);
    if (existsSync(link) && realpathSync(link) === folder) continue;
    rmSync(link, { force: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(folder, link, "junction");
  }
}

function sameStage(a: Stage, b: Stage): boolean {
  const same = (x: Map<string, string>, y: Map<string, string>) =>
    x.size === y.size && [...x].every(([path, text]) => y.get(path) === text);
  return same(a.files, b.files) && same(a.links, b.links);
}

/** The core's own files, each with an import of the web names it uses and its native() calls swapped for forwarders, both
 * kept off its lines so scriptc's errors point at the right ones. */
function stageOf(project: Project, surface: Surface, dev: boolean): Stage {
  const dir = join(project.root, ".tscore", "stage");
  const staged: Stage = { dir, files: new Map(), links: new Map(), sources: new Map() };
  const checker = project.program.getTypeChecker();
  const natives = nativeCalls(project.program, checker);
  const packages = new Set<string>();
  const sources: Record<string, string> = {};
  for (const file of project.program.getSourceFiles()) {
    const path = relative(project.root, file.fileName);
    if (file.isDeclarationFile || path.startsWith("..") || isAbsolute(path)) continue;
    if (path.startsWith(`node_modules${sep}`)) {
      const pkg = sourcePackage(project.root, file.fileName);
      if (!pkg) continue;
      if (!packages.has(pkg)) stagePackage(project.root, staged, pkg);
      packages.add(pkg);
      sources[posix(pkg)] = posix(relative(dir, realpathSync(join(project.root, pkg))));
    } else {
      const top = path.split(sep)[0]!;
      sources[posix(top)] = posix(join("..", "..", top));
    }
    const used = webNamesIn(file, project.program, checker);
    let text = file.text;
    let suffix = used.length > 0 ? `\n;import { ${used.join(", ")} } from "tscore/web";\n` : "";
    const start = (node: ts.Node) => ts.tokenStartOfNode(node);
    const forwarded = natives
      .filter((call) => call.file === file.fileName)
      .sort((a, b) => start(b.node) - start(a.node));
    for (const call of forwarded) {
      const lines = text.slice(start(call.node), call.node.end).split("\n").length;
      text = `${text.slice(0, start(call.node))}native_${identifier(call.id)}${"\n".repeat(lines - 1)}${text.slice(call.node.end)}`;
    }
    if (forwarded.length > 0) {
      const names = [...new Set(forwarded.map((call) => `native_${identifier(call.id)}`))];
      suffix += `\n;import { ${names.join(", ")} } from "${importPath(dirname(path), "natives.ts")}";\n`;
    }
    staged.files.set(path, text + suffix);
    staged.sources.set(path, {
      file: file.fileName,
      text: file.text,
      suffix: forwarded.length > 0 ? undefined : suffix,
    });
  }
  if (natives.length > 0)
    staged.files.set("natives.ts", nativesFile(surface, nativeImports(project, surface)));
  staged.files.set(
    "entry.ts",
    entryFile(surface, importPath(".", relative(project.root, project.entry)), dev),
  );
  staged.files.set("profile.json", JSON.stringify(profile(project.name, dev, sources), null, 2));
  staged.files.set("node.ts", nodeFile(dev));
  // The packages the core reaches take tscore's web functions, Node's process, setImmediate and global as browser
  // bundlers give them, and their browser builds as they compile (one of our scriptc patches): scriptc's own timers, crypto, performance and process, and Node's
  // modules, are refused in a library. And a workspace root of its own: scriptc otherwise finds a monorepo's root above,
  // takes a staged package for that workspace's member of the same name, and compiles the member's files instead.
  const globals = Object.fromEntries([
    ...[...packageNames].map((name) => [name, webModule]),
    ...["process", "setImmediate", "clearImmediate", "global"].map((name) => [name, "./node.ts"]),
  ]);
  staged.files.set(
    "package.json",
    JSON.stringify(
      {
        name: project.name,
        private: true,
        type: "module",
        workspaces: ["packages/*"],
        scriptc: { globals, conditions: ["browser"], nodeTypes: false },
      },
      null,
      2,
    ),
  );
  // scriptc checks the core's types as it compiles it, with the strictness its own tsconfig asks for.
  const checks = Object.fromEntries(
    Object.entries(project.options).filter(([, value]) => typeof value === "boolean"),
  );
  staged.files.set(
    "tsconfig.json",
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          ...checks,
          target: "es2022",
          module: "esnext",
          moduleResolution: "bundler",
          allowImportingTsExtensions: true,
          noEmit: true,
        },
      },
      null,
      2,
    ),
  );
  return staged;
}

/** Writes what the Node core's bundle starts from into .tscore/dev: the entry, the Node names, and the app's own tscore.
 * Returns whether any of it changed. */
export function writeDevStage(project: Project, surface: Surface): boolean {
  const dir = join(project.root, ".tscore", "dev");
  const from = (file: string) => importPath(dir, file);
  const files = {
    "entry.ts": entryFile(surface, from(project.entry), true),
    "node.ts": nodeFile(true),
    "natives.ts": nativesFile(surface, nativeImports(project, surface, from)),
    "tscore.ts": devTscore(surface, from(join(sourceDir, "index.ts"))),
  };
  return Object.entries(files)
    .map(([name, text]) => write(join(dir, name), text))
    .includes(true);
}

/** A path with forward slashes, as imports, manifests and generated source spell it on every system. */
function posix(path: string): string {
  return path.split(sep).join("/");
}

/** The relative import from one folder to a file, in the stage's own terms. */
function importPath(from: string, to: string): string {
  const path = posix(relative(from, to));
  return path.startsWith(".") ? path : `./${path}`;
}

/** The type imports natives.ts needs, by file: each interface and every named type its methods use, which must be exported. */
function nativeImports(
  project: Project,
  surface: Surface,
  from = (file: string) => importPath(".", relative(project.root, file)),
): Map<string, string[]> {
  const names = new Set<string>();
  const visit = (type: TypeRef) => {
    if (type.kind === "named") {
      if (names.has(type.name)) return;
      names.add(type.name);
      const named = surface.types.find((candidate) => candidate.name === type.name);
      if (named?.kind === "struct") named.fields.forEach((field) => visit(field.type));
      if (named?.kind === "union")
        named.cases.forEach((c) => c.fields.forEach((field) => visit(field.type)));
    } else if (type.kind === "array" || type.kind === "map" || type.kind === "optional")
      visit(type.of);
  };
  for (const native of surface.natives) {
    names.add(native.interfaceName);
    for (const method of native.methods) {
      method.params.forEach((param) => visit(param.type));
      if (method.returns) visit(method.returns);
    }
  }
  const imports = new Map<string, string[]>();
  for (const name of names) {
    const file = surface.where[name];
    if (!file) continue;
    const declaration = project.program.getSourceFile(file);
    const exported = declaration?.statements.nodes.some(
      (statement) =>
        typeDeclarations.has(statement.kind) &&
        (statement as { name?: ts.Identifier }).name?.text === name &&
        ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export,
    );
    if (!exported)
      throw new BuildError([
        {
          file,
          line: 1,
          column: 1,
          message: `export ${name}: the native interface's forwarders import it`,
          id: "native-export",
        },
      ]);
    const path = from(file);
    imports.set(path, [...(imports.get(path) ?? []), name]);
  }
  return imports;
}

const typeDeclarations = new Set([
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ClassDeclaration,
]);

/** A source package's manifest, and its own dependencies linked where its staged files find them, as for its type imports. */
function stagePackage(root: string, staged: Stage, pkg: string) {
  staged.files.set(
    join(pkg, "package.json"),
    readFileSync(join(root, pkg, "package.json"), "utf8"),
  );
  const dependencies = join(realpathSync(join(root, pkg)), "node_modules");
  if (existsSync(dependencies)) staged.links.set(join(pkg, "node_modules"), dependencies);
}

/**
 * A package scriptc compiles from its TypeScript ("scriptc": { "source": true }), as fdn is: its files are staged like the
 * core's, so its fetch and timers are tscore's too. tscore itself is left where it is. Returns its folder under the root.
 */
function sourcePackage(root: string, file: string): string | null {
  for (
    let folder = dirname(file);
    relative(root, folder).startsWith(`node_modules${sep}`);
    folder = dirname(folder)
  ) {
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: string;
      scriptc?: { source?: boolean };
    };
    return pkg.scriptc?.source === true && pkg.name !== "@appfoundation/tscore"
      ? relative(root, folder)
      : null;
  }
  return null;
}

function webNamesIn(file: ts.SourceFile, program: ts.Program, checker: ts.TypeChecker): string[] {
  const used = new Set<string>();
  ts.walkPreorder(file, (node) => {
    if (!isIdentifier(node) || !webNames.has(node.text) || !isFreeReference(node)) return;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    if (
      declarations.length > 0 &&
      declarations.every((declaration) =>
        isLibraryFile(ts.getSourceFileOfNode(declaration), program),
      )
    )
      used.add(node.text);
  });
  return [...used].sort();
}

function isFreeReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    (isPropertyAccessExpression(parent) && parent.name === node) ||
    (isQualifiedName(parent) && parent.right === node)
  )
    return false;
  if (
    (isPropertyAssignment(parent) ||
      isPropertyDeclaration(parent) ||
      isMethodDeclaration(parent) ||
      isPropertySignature(parent)) &&
    parent.name === node
  )
    return false;
  return !isImportSpecifier(parent) && !isExportSpecifier(parent);
}

function isLibraryFile(file: ts.SourceFile, program: ts.Program): boolean {
  return (
    program.isSourceFileDefaultLibrary(file) ||
    (file.isDeclarationFile && file.fileName.includes("/node_modules/"))
  );
}

/** Runs a tool to its end. Returns its exit code and what it wrote, stderr first. */
export function run(
  command: string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0]!, command.slice(1), {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code: code ?? 1, output: (stderr + stdout).trim(), stdout }),
    );
  });
}

/** Where a command is on PATH, as a shell would find it. */
export function which(name: string, path = process.env.PATH ?? ""): string | undefined {
  const extensions =
    process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const file = join(dir, name + extension);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {}
    }
  }
}

/** Runs the pinned, patched scriptc in the stage, with its Zig, cross-compiling when crossTarget is set. */
function scriptc(
  args: string[],
  cwd: string,
  crossTarget?: string,
  signal?: AbortSignal,
): Promise<Ran> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", join(scriptcHome(), "zig")]
      .filter(Boolean)
      .join(delimiter),
    SCRIPTC_TARGET: crossTarget,
  };
  if (!crossTarget) delete env.SCRIPTC_TARGET;
  // scriptc keys its caches on its own version and compiler files, not on the runtime packs our patches rebuild, so
  // they live beside the build, which setup empties whenever the patches change.
  env.SCRIPTC_CACHE_DIR ??= join(scriptcHome(), "cache", "build");
  env.SCRIPTC_STATE_DIR ??= join(scriptcHome(), "cache", "compiler");
  return run([...scriptcCommand(), ...args], { cwd, env, signal });
}

type Ran = { code: number; output: string; stdout: string };

/** Compiles the staged core. Its errors point at the core's own files, each with scriptc's hint as its fix. */
async function compile(
  project: Project,
  stageDir: string,
  target: Target,
  dev: boolean,
  out: string,
  signal?: AbortSignal,
): Promise<{ archive: string; warnings: Problem[] }> {
  const crossTarget = scriptcTargets[target];
  if (!crossTarget && target !== hostTarget)
    fail(
      `a core for ${target} builds on ${target} itself: scriptc cross-compiles only to iOS and Android`,
      "target",
    );
  if (target === "android" && !existsSync(runtimePack(target)))
    fail(
      "scriptc was built without Android, as there was no Android NDK: install one with Android Studio's SDK Manager, then run tscore setup again",
      "setup",
    );
  // What a stopped build left beside it.
  if (existsSync(dirname(out)))
    for (const name of readdirSync(dirname(out)))
      if (name.startsWith(".scriptc-"))
        rmSync(join(dirname(out), name), { recursive: true, force: true });
  const { output, stdout } = await scriptc(
    [
      "build",
      "--lib",
      "--print=diagnostics",
      "--profile",
      join(stageDir, "profile.json"),
      "-o",
      out,
    ],
    stageDir,
    crossTarget,
    signal,
  );
  const atRoot = (text: string) =>
    text.replaceAll(stageDir, project.root).replaceAll(posix(stageDir), posix(project.root));
  const failed = () =>
    fail(atRoot(output) || `scriptc failed for ${target} without saying why`, "scriptc");
  const envelope = parseEnvelope(stdout) ?? failed();
  const problems = (severity: string) =>
    envelope.diagnostics
      .filter((diagnostic) => diagnostic.severity === severity)
      .map((diagnostic): Problem => ({
        file: atRoot(diagnostic.file),
        line: diagnostic.line,
        column: diagnostic.column,
        id: diagnostic.code,
        message: atRoot(diagnostic.message),
        ...(diagnostic.hint ? { fix: atRoot(diagnostic.hint) } : {}),
      }));
  if (!envelope.success) {
    const errors = problems("error");
    if (errors.length === 0) failed();
    throw new BuildError(errors);
  }
  writeAcknowledgements(project, dirname(out), target);
  return { archive: out, warnings: problems("warning") };
}

type Envelope = {
  success: boolean;
  diagnostics: {
    severity: string;
    code: string;
    file: string;
    line: number;
    column: number;
    message: string;
    hint?: string;
  }[];
};

/** The JSON scriptc's --print=diagnostics writes, or nothing when it stopped before writing it. */
function parseEnvelope(stdout: string): Envelope | undefined {
  try {
    return JSON.parse(stdout) as Envelope;
  } catch {}
}

/** The licenses an app that ships this core must include: tscore's, scriptc's, and those of the runtime code it links. */
function writeAcknowledgements(project: Project, dir: string, target: Target) {
  const packages = join(scriptcHome(), "src", "packages");
  const runtime = [
    `runtime-${runtimes[target]}`,
    ...(existsSync(packages)
      ? readdirSync(packages).filter((name) => name.startsWith("runtime-"))
      : []),
  ]
    .map((name) => join(packages, name, "artifacts", "licenses"))
    .find((folder) => existsSync(folder));
  const parts = [
    `${project.name} core: built with tscore (Apache-2.0) and scriptc (Apache-2.0).`,
    `scriptc\n\n${readFileSync(join(scriptcHome(), "src", "LICENSE"), "utf8")}`,
  ];
  for (const file of runtime
    ? readdirSync(runtime)
        .filter((name) => name.endsWith(".txt"))
        .sort()
    : [])
    parts.push(`${basename(file, ".txt")}\n\n${readFileSync(join(runtime!, file), "utf8")}`);
  write(join(dir, "ACKNOWLEDGEMENTS.txt"), `${parts.join(`\n\n${"-".repeat(72)}\n\n`)}\n`);
}

/** The surface as one JSON manifest, so a diff shows what changed for native code. Returns its path. */
export function writeSurface(project: Project, surface: Surface): string {
  const file = join(project.root, ".tscore", "core.surface.json");
  const where = Object.fromEntries(
    Object.entries(surface.where).map(([name, path]) => [
      name,
      posix(relative(project.root, path)),
    ]),
  );
  write(file, `${JSON.stringify({ ...surface, where }, null, 2)}\n`);
  return file;
}

/** TSCORE_SCRIPTC's build (scriptc's dist/main.js), else the one tscore setup made. */
function scriptcHome(): string {
  return process.env.TSCORE_SCRIPTC
    ? resolve(process.env.TSCORE_SCRIPTC, "../../../../..")
    : installedScriptc;
}

const runtimePack = (target: Target) =>
  join(scriptcHome(), "src", "packages", `runtime-${runtimes[target]}`, "artifacts");

/** TSCORE_SCRIPTC's build under node, else what tscore setup built: its native compiler, which compiles about twice as
 * fast, or scriptc under node where that didn't build. */
function scriptcCommand(): string[] {
  if (process.env.TSCORE_SCRIPTC) return [process.execPath, process.env.TSCORE_SCRIPTC];
  const native = join(installedScriptc, "native", "bin", "scriptc");
  if (existsSync(native)) return [native];
  const cli = join(installedScriptc, "src", "packages", "cli", "dist", "main.js");
  if (existsSync(cli)) return [process.execPath, cli];
  fail(
    `no scriptc in ${installedScriptc}: run tscore setup once, which builds it in about twenty minutes`,
    "setup",
  );
}

/** Whether the native compiler is there. tscore dev runs a core without it. */
export function hasScriptc(): boolean {
  return process.env.TSCORE_SCRIPTC !== undefined || existsSync(join(installedScriptc, "built"));
}

/** The loopback port the core's name gives, where tscore dev listens for apps that can't read its folder. */
export const devPort = (name: string) => 45000 + (hash(name) % 2000);

/** FNV-1a, as every host computes it. */
export function hash(name: string): number {
  let value = 2166136261;
  for (const byte of new TextEncoder().encode(name))
    value = Math.imul(value ^ byte, 16777619) >>> 0;
  return value;
}

/** Where tscore dev and the debug apps find each other. */
export const reloadFolder = (project: { root: string }) => join(project.root, ".tscore", "reload");

/** The tscore dev running the core for this project's apps, which says so in .tscore/reload/dev until it stops. */
export function runningDev(project: { root: string }): { port: number; pid: number } | undefined {
  try {
    const text = readFileSync(join(reloadFolder(project), "dev"), "utf8");
    const [port, pid] = text.split(" ").map(Number) as [number, number];
    process.kill(pid, 0);
    return { port, pid };
  } catch {}
}

/** Writes the C header with its module map, and returns the folder they're in. */
function writeHeader(project: Project): string {
  const include = join(project.root, ".tscore", "include", project.module);
  write(join(include, `${project.name}.h`), header(project.name));
  write(join(include, "module.modulemap"), moduleMap(project.name, project.module));
  return include;
}

/** Every Apple slice of the core in one XCFramework, its header and module map in a folder of their own, to ship without tscore. */
export async function packXCFramework(
  project: Project,
  surface: Surface,
  outDir: string,
  dev: boolean,
): Promise<string> {
  const archives = await buildCore(project, surface, ["ios", "ios-simulator", "macos"], dev);
  const headers = join(project.root, ".tscore", "xcframework-headers");
  rmSync(headers, { recursive: true, force: true });
  cpSync(writeHeader(project), join(headers, project.module), { recursive: true });
  const framework = join(resolve(outDir), `${project.className}.xcframework`);
  rmSync(framework, { recursive: true, force: true });
  const { code, output } = await run([
    "xcodebuild",
    "-create-xcframework",
    ...archives.flatMap((archive) => ["-library", archive, "-headers", headers]),
    "-output",
    framework,
  ]);
  if (code !== 0) fail(`xcodebuild couldn't make the XCFramework:\n${output}`, "link");
  for (const archive of archives)
    cpSync(
      join(dirname(archive), "ACKNOWLEDGEMENTS.txt"),
      join(outDir, `ACKNOWLEDGEMENTS-${basename(dirname(archive))}.txt`),
    );
  return framework;
}

const grantsFor = (surface: Surface, dev: boolean) =>
  surface.grants.filter((grant) => dev || !grant.development).map((grant) => grant.text);

const sourceOf = (project: Project) => posix(relative(project.root, project.entry));

/** Writes the header, module map and Swift API. Returns the Swift file's path. */
export function writeSwift(
  project: Project,
  surface: Surface,
  swiftDir: string,
  dev: boolean,
): string {
  writeHeader(project);
  const file = join(swiftDir, `${project.className}.swift`);
  const reload = dev ? reloadFolder(project) : undefined;
  write(
    file,
    swiftFile(surface, {
      name: project.name,
      className: project.className,
      module: project.module,
      grants: grantsFor(surface, dev),
      source: sourceOf(project),
      reload,
      api: apiOf(surface),
      parts: apiParts(surface),
    }),
  );
  return file;
}

/** Writes the Kotlin API into its package's folder under kotlinDir. Returns the file's path. */
export function writeKotlin(
  project: Project,
  surface: Surface,
  kotlinDir: string,
  kotlinPackage: string,
  dev: boolean,
): string {
  const file = join(kotlinDir, ...kotlinPackage.split("."), `${project.className}.kt`);
  write(
    file,
    kotlinFile(surface, {
      name: project.name,
      className: project.className,
      kotlinPackage,
      grants: grantsFor(surface, dev),
      source: sourceOf(project),
      ...(dev
        ? {
            dev: {
              folder: reloadFolder(project),
              api: apiOf(surface),
              parts: apiParts(surface),
            },
          }
        : {}),
    }),
  );
  return file;
}

/** Writes the C# API into csharpDir. Returns the file's path. */
export function writeCSharp(
  project: Project,
  surface: Surface,
  csharpDir: string,
  namespace: string,
  dev: boolean,
): string {
  const file = join(csharpDir, `${project.className}.cs`);
  write(
    file,
    csharpFile(surface, {
      name: project.name,
      className: project.className,
      namespace,
      grants: grantsFor(surface, dev),
      source: sourceOf(project),
      ...(dev ? { dev: { folder: reloadFolder(project), parts: apiParts(surface) } } : {}),
    }),
  );
  return file;
}

/** Writes the Rust API into rustDir, for the app to include!. Returns the file's path. */
export function writeRust(
  project: Project,
  surface: Surface,
  rustDir: string,
  dev: boolean,
): string {
  const file = join(rustDir, `${project.name}_core.rs`);
  write(
    file,
    rustFile(surface, {
      name: project.name,
      className: project.className,
      grants: grantsFor(surface, dev),
      source: sourceOf(project),
      ...(dev ? { dev: { folder: reloadFolder(project), parts: apiParts(surface) } } : {}),
    }),
  );
  return file;
}

/** The surface as the running app's generated code sees it, as a digest: docs, samples, grants and where types live
 * don't change it. A reload loads a core only into an app built against the same one. */
export function apiOf(surface: Surface): string {
  const text = JSON.stringify(surface, (key, value) =>
    ["docs", "sample", "grants", "where", "replay"].includes(key) ? undefined : value,
  );
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The same for each export with the types it reaches, so a reload is refused only when one the app has changed or went. */
export function apiParts(surface: Surface): Record<string, string> {
  const types = new Map(surface.types.map((type) => [type.name, type]));
  const digest = (exported: object) => {
    const reached = new Set<string>();
    const read = (value: unknown) =>
      JSON.stringify(value, function (this: { kind?: string }, key, inner: unknown) {
        if (["docs", "sample", "calls", "budget", "replay"].includes(key)) return undefined;
        if (key === "name" && this.kind === "named") reached.add(inner as string);
        return inner;
      });
    let text = read(exported);
    for (const name of reached) text += read(types.get(name) ?? null);
    return createHash("sha256").update(text).digest("hex").slice(0, 8);
  };
  return Object.fromEntries([
    ...[...surface.functions, ...surface.states, ...surface.events, ...surface.models].map(
      (value) => [value.name, digest(value)],
    ),
    ...surface.natives.map((native) => [`native ${native.id}`, digest(native)]),
  ]) as Record<string, string>;
}

/** Links a dev archive into a dylib in .tscore/reload and points `current` at it, for the running app to load. */
export async function linkReload(
  project: Project,
  surface: Surface,
  archive: string,
  target: "ios-simulator" | "macos",
): Promise<string> {
  const dir = reloadFolder(project);
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir)
    .filter((file) => file.endsWith(".dylib"))
    .sort()
    .slice(0, -4))
    rmSync(join(dir, old), { force: true });
  const out = join(dir, `lib${project.name}-${Date.now()}.dylib`);
  const [sdk, triple] = appleTargets[target];
  const { code, output } = await run([
    "xcrun",
    "--sdk",
    sdk,
    "clang",
    "-dynamiclib",
    "-target",
    triple,
    "-Wl,-all_load",
    archive,
    "-lc++",
    "-o",
    out,
  ]);
  if (code !== 0) fail(`linking the reload library failed:\n${output}`, "link");
  // The API first, so a running app built against another API leaves this core alone.
  writeFileSync(join(dir, "current.new"), `${apiOf(surface)}\n${out}`);
  renameSync(join(dir, "current.new"), join(dir, "current"));
  return out;
}

/** Links the Windows archive and its turn file into dllDir/<name>.dll with MSVC, from a Developer Command Prompt. */
export async function linkWindows(
  project: Project,
  archive: string,
  dllDir: string,
  dev: boolean,
): Promise<string> {
  const include = writeHeader(project);
  const objects = join(project.root, ".tscore", "dll");
  const source = join(objects, `${project.name}_dll.c`);
  write(source, dllFile(project.name));
  const out = join(dllDir, `${project.name}.dll`);
  mkdirSync(dllDir, { recursive: true });
  const flags = dev ? ["/Zi", "/Od"] : ["/O2"];
  const { code, output } = await run([
    msvc("cl"),
    "/nologo",
    "/LD",
    ...flags,
    `/I${include}`,
    source,
    archive,
    `/Fe:${out}`,
    `/Fo:${objects}\\`,
    "/link",
    "ws2_32.lib",
    "bcrypt.lib",
    "advapi32.lib",
    "ntdll.lib",
  ]);
  if (code !== 0) fail(`linking ${basename(out)} failed:\n${output}`, "link");
  return out;
}

function msvc(tool: "cl" | "lib"): string {
  return (
    which(tool) ??
    fail(
      `the core's DLL needs MSVC's ${tool}.exe: build from a Developer Command Prompt for Visual Studio`,
      "link",
    )
  );
}

/** Links the Android archive and its JNI file into jniDir/arm64-v8a/lib<name>.so with the NDK's clang, in 16 KB pages. */
export async function linkAndroid(
  project: Project,
  archive: string,
  jniDir: string,
  kotlinPackage: string,
  dev: boolean,
): Promise<string> {
  const out = join(jniDir, "arm64-v8a", `lib${project.name}.so`);
  return linkSharedAndroid(
    project,
    archive,
    `${project.name}_jni.c`,
    jniFile(project.name, kotlinPackage, project.className),
    out,
    dev,
  );
}

/** Links a dev archive into a fresh .so in .tscore/reload-android, for tscore dev to load into the running app. */
export async function linkAndroidReload(project: Project, archive: string): Promise<string> {
  const dir = join(project.root, ".tscore", "reload-android");
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir).filter((file) => file.endsWith(".so")))
    rmSync(join(dir, old), { force: true });
  return linkSharedAndroid(
    project,
    archive,
    `${project.name}_reload.c`,
    jniReloadFile(project.name),
    join(dir, `lib${project.name}-${Date.now()}.so`),
    true,
  );
}

async function linkSharedAndroid(
  project: Project,
  archive: string,
  sourceName: string,
  sourceText: string,
  out: string,
  dev: boolean,
): Promise<string> {
  const include = writeHeader(project);
  const source = join(project.root, ".tscore", "jni", sourceName);
  write(source, sourceText);
  mkdirSync(dirname(out), { recursive: true });
  const flags = dev ? ["-g", "-O0"] : ["-O2", "-Wl,--gc-sections", "-Wl,-s"];
  const { code, output } = await run([
    ndkTool("clang"),
    "--target=aarch64-linux-android26",
    "-shared",
    "-fPIC",
    ...flags,
    "-I",
    include,
    source,
    archive,
    "-o",
    out,
    "-llog",
    "-lm",
    "-ldl",
    "-Wl,-z,max-page-size=16384",
    "-Wl,--no-undefined",
  ]);
  if (code !== 0) fail(`linking ${basename(out)} failed:\n${output}`, "link");
  return out;
}

/** The Android SDK: ANDROID_HOME, ANDROID_SDK_ROOT, or where Android Studio puts it on this system. */
export function androidSdk(): string {
  const fallback =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Android", "sdk")
      : process.platform === "win32"
        ? join(process.env.LOCALAPPDATA ?? homedir(), "Android", "Sdk")
        : join(homedir(), "Android", "Sdk");
  return process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? fallback;
}

/** The Android NDK: ANDROID_NDK_ROOT, or the newest one in the SDK. */
export function androidNdk(): string | undefined {
  if (process.env.ANDROID_NDK_ROOT) return process.env.ANDROID_NDK_ROOT;
  const folder = join(androidSdk(), "ndk");
  const newest = existsSync(folder)
    ? readdirSync(folder)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1)
    : undefined;
  return newest && join(folder, newest);
}

function ndkTool(name: "clang" | "llvm-ar"): string {
  const windows = process.platform === "win32";
  const prebuilt = `${windows ? "windows" : process.platform}-x86_64`;
  return join(
    androidNdk() ??
      fail(
        `no Android NDK in ${join(androidSdk(), "ndk")}: install one with Android Studio's SDK Manager, or set ANDROID_NDK_ROOT`,
        "link",
      ),
    "toolchains",
    "llvm",
    "prebuilt",
    prebuilt,
    "bin",
    windows ? `${name}.exe` : name,
  );
}

/** Writes only when the text changed, so Xcode doesn't rebuild what didn't. Returns whether it did. */
function write(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}
