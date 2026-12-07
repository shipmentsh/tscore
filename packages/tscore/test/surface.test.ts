import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

// What tscore build reads from a core: the kitchen fixture uses every kind of export.
import { expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { checkCompiles } from "../cli/build/core.ts";
import { loadProject, type Project } from "../cli/build/project.ts";
import { installedScriptc } from "../cli/build/scriptc.ts";
import { checkedOrAll } from "../cli/commands/check.ts";
import { BuildError } from "../cli/errors.ts";
import { csharpFile } from "../cli/generate/csharp/index.ts";
import { entryFile } from "../cli/generate/entry.ts";
import { kotlinFile } from "../cli/generate/kotlin/index.ts";
import { rustFile } from "../cli/generate/rust/index.ts";
import { swiftFile } from "../cli/generate/swift/index.ts";

const surface = check(loadProject(join(import.meta.dirname, "kitchen")));

test("states, inputs and derived values, with what is kept", () => {
  const roles = Object.fromEntries(
    surface.states.map((value) => [value.name, `${value.role}${value.keep ? " kept" : ""}`]),
  );
  expect(roles).toEqual({
    notes: "state kept",
    token: "state",
    search: "input",
    count: "derived",
    online: "derived",
    active: "derived",
  });
});

test("call modes and turn budgets", () => {
  const fns = Object.fromEntries(
    surface.functions.map((fn) => [fn.name, `${fn.calls}${fn.budget ? ` ${fn.budget}` : ""}`]),
  );
  expect(fns).toMatchObject({ addNote: "parallel", importAll: "parallel 1000", unlock: "latest" });
});

test("a screen model and its parts", () => {
  const model = surface.models[0]!;
  expect(model.className).toBe("NotesScreenModel");
  expect(model.params.map((param) => param.name)).toEqual(["filter"]);
  expect(model.values.map((value) => `${value.name} ${value.role}`)).toEqual([
    "text input",
    "chosen input",
    "view derived",
    "canClear derived",
  ]);
  expect(model.events.map((value) => value.name)).toEqual(["cleared"]);
  expect(model.functions.map((fn) => `${fn.name} ${fn.calls}`)).toEqual([
    "clear queue",
    "add parallel",
  ]);
});

test("a tagged union, with each case's fields", () => {
  const view = surface.types.find((type) => type.name === "ListView");
  expect(view?.kind).toBe("union");
  if (view?.kind !== "union") return;
  expect(
    view.cases.map((c) => `${c.name}(${c.fields.map((field) => field.name).join(", ")})`),
  ).toEqual(["Loading()", "Empty(searching)", "List(rows, count)"]);
});

test("a native interface and its kinds of method", () => {
  expect(surface.natives).toHaveLength(1);
  expect(surface.natives[0]!.methods.map((method) => `${method.name} ${method.kind}`)).toEqual([
    "unlock call",
    "vibrate notice",
    "places stream",
  ]);
});

/** The problems tscore finds in a core made of this source, each as its line and id. */
async function problemsIn(
  source: string,
  find: (project: Project) => unknown = check,
  files: Record<string, string> = {},
): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "tscore-problems-"));
  try {
    writeFileSync(join(root, "package.json"), '{ "name": "broken", "type": "module" }');
    for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
    mkdirSync(join(root, "node_modules"));
    symlinkSync(join(import.meta.dirname, ".."), join(root, "node_modules", "tscore"));
    mkdirSync(join(root, "core"));
    writeFileSync(join(root, "core", "index.ts"), source);
    try {
      await find(loadProject(root));
      return [];
    } catch (error) {
      return (error as BuildError).problems.map(
        (problem) =>
          `${relative(root, problem.file)}:${problem.line} ${problem.id}${problem.fix ? " with a fix" : ""}`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("@int makes a number whole in every place it's written", async () => {
  const source = [
    'import { derived, state } from "tscore";',
    "export type Note = {",
    "  /** @int */",
    "  likes: number;",
    "  score: number;",
    "};",
    "export const notes = state<Note[]>([]);",
    "/** @int */",
    "export const count = derived(() => notes.get().length);",
    "/** @int */",
    "export async function total(/** @int */ from: number): Promise<number> {",
    "  return from + count.get();",
    "}",
    "",
  ].join("\n");
  let kinds: string[] = [];
  await problemsIn(source, (project) => {
    const found = check(project);
    const note = found.types.find((type) => type.name === "Note");
    const fields = note?.kind === "struct" ? note.fields : [];
    const total = found.functions[0]!;
    kinds = [
      ...fields.map((field) => `${field.name} ${field.type.kind}`),
      `count ${found.states.find((value) => value.name === "count")?.type.kind}`,
      `from ${total.params[0]!.type.kind}`,
      `total ${total.returns?.kind}`,
    ];
  });
  expect(kinds).toEqual(["likes int", "score number", "count int", "from int", "total int"]);
});

test("JavaScript's own types are refused at the core's line", async () => {
  const source =
    'import { state } from "tscore";\ntype Note = { id: string };\nexport const byId = state<Map<string, Note>>(new Map());\nexport const part = state<Partial<Note>>({});\nexport const at = state<Date>(new Date());\n';
  expect(await problemsIn(source)).toEqual([
    "core/index.ts:3 surface-type",
    "core/index.ts:4 surface-unnamed-type",
    "core/index.ts:5 surface-type",
  ]);
});

test("every surface problem is reported in one run, each with its id", async () => {
  const source =
    'import { state } from "tscore";\nexport const limit = 3;\nexport function sum(a: number, b: number): number {\n  return a + b;\n}\nexport const token = state("", { keep: true, private: true });\ninterface State<T> { value: T }\nexport const mine: State<number> = { value: 1 };\n';
  expect(await problemsIn(source)).toEqual([
    "core/index.ts:2 surface-unsupported-export",
    "core/index.ts:3 surface-sync-function",
    "core/index.ts:6 surface-keep-private",
    "core/index.ts:8 surface-unsupported-export",
  ]);
});

test("types the generated APIs can't name are refused", async () => {
  const source = [
    'import { state } from "tscore";',
    'import type { User as Other } from "../other.ts";',
    "export type Page<T> = { items: T[] };",
    "export type User = { name: string };",
    'export type Kind = "a-b" | "aB";',
    'export type Row = { "first-name": string };',
    "export const page = state<Page<User>>({ items: [] });",
    'export const user = state<User>({ name: "" });',
    'export const other = state<Other>({ id: "" });',
    'export const kind = state<Kind>("aB");',
    'export const row = state<Row>({ "first-name": "" });',
    'export const pair = state<[number, string]>([1, ""]);',
    'export const one = state<"x">("x");',
    "export const byNumber = state<Record<number, string>>({});",
    "",
  ].join("\n");
  expect(
    await problemsIn(source, check, { "other.ts": "export type User = { id: string };\n" }),
  ).toEqual([
    "core/index.ts:6 surface-name",
    "core/index.ts:7 surface-generic-type",
    "core/index.ts:9 surface-type-name",
    "core/index.ts:10 surface-case-names",
    "core/index.ts:12 surface-type",
    "core/index.ts:13 surface-type",
    "core/index.ts:14 surface-type",
  ]);
});

test("exports whose names the generated classes can't keep apart are refused", async () => {
  expect(await problemsIn("export default async function run(): Promise<void> {}\n")).toEqual([
    "core/index.ts:1 surface-default-export",
  ]);
  expect(
    await problemsIn('import { state } from "tscore";\nexport const setActive = state(false);\n'),
  ).toEqual(["core/index.ts:2 surface-member-name"]);
  expect(
    await problemsIn(
      'import { input } from "tscore";\nexport const count = input(0);\nexport async function setCount(): Promise<void> {}\n',
    ),
  ).toEqual(["core/index.ts:3 surface-member-name"]);
});

test("names each language keeps for itself, and types that shadow each other, come out written", async () => {
  const source = [
    'import { state } from "tscore";',
    "export type User = { name: string };",
    "export type Post = { body: string };",
    "export type Tag = { tag: string; default: boolean; final: boolean; crate: string; self: number };",
    'export type Event = { type: "user"; user: User } | { type: "post"; post: Post };',
    "export type Empty = {};",
    "export type Doc = { text: string };",
    'export const doc = state<Doc>({ text: "" }, { sample: { text: \'"## and "### too\' } });',
    "export const type = state(0);",
    "export async function tag(): Promise<Tag> {",
    "  throw new Error();",
    "}",
    "export async function last(): Promise<Event> {",
    "  throw new Error();",
    "}",
    "export async function empty(): Promise<Empty> {",
    "  return {};",
    "}",
    'export async function later(first = "x", second: number): Promise<void> {}',
    "",
  ].join("\n");
  const options = { name: "app", className: "AppCore", grants: [], source: "core/index.ts" };
  let files: Record<string, string> = {};
  await problemsIn(source, (project) => {
    const found = check(project);
    files = {
      swift: swiftFile(found, { ...options, module: "AppCoreC" }),
      kotlin: kotlinFile(found, { ...options, namespace: "x.y" }),
      csharp: csharpFile(found, { ...options, namespace: "X" }),
      rust: rustFile(found, options),
      entry: entryFile(found, "./core/index.ts", false),
    };
  });
  expect(files.swift).toContain("`default` = try container.decode(Bool.self");
  expect(files.swift).toContain('####"{"text":"\\"## and \\"### too"}"####');
  expect(files.kotlin).toContain("val user: x.y.User,");
  expect(files.kotlin).toContain("data object Empty");
  expect(files.csharp).toContain('[property: JsonPropertyName("tag")] string TagValue');
  expect(files.csharp).toContain("global::X.User UserValue");
  expect(files.csharp).toContain("LaterAsync(string? first, double second)");
  expect(files.rust).toContain("pub r#final: bool,");
  expect(files.rust).toContain("pub crate_: String,");
  expect(files.rust).toContain("pub self_: f64,");
  expect(files.rust).toContain("first: Option<&str>, second: f64");
  expect(files.rust).toContain("*self.imp().r#type.borrow()");
  expect(files.entry).toContain('import * as core from "./core/index.ts";');
  expect(files.entry).toContain("await core.tag()");
});

test("a host's null reaches a parameter that takes undefined but not null as undefined", async () => {
  const source = [
    "export async function open(id: string | undefined): Promise<void> {}",
    "export async function pick(id: string | null): Promise<void> {}",
    "export async function either(id: string | null | undefined): Promise<void> {}",
    "",
  ].join("\n");
  let entry = "";
  await problemsIn(source, (project) => {
    entry = entryFile(check(project), "./core/index.ts", false);
  });
  expect(entry).toContain("await core.open(a[0] ?? undefined)");
  expect(entry).toContain("await core.pick(a[0])");
  expect(entry).toContain("await core.either(a[0])");
});

test("a state made with a literal starts at it natively, and previews show it when it has no sample", async () => {
  const source = [
    'import { state } from "tscore";',
    "export type Choice = { status: string; label: string };",
    'const choices: Choice[] = [{ status: "todo", label: "To do" }];',
    "export const loading = state(true);",
    "export const statuses = state<Choice[]>([...choices]);",
    "export const listed = state(choices);",
    'export const title = state("Notes");',
    "export const empty = state(0);",
    "export const later = state(Date.now());",
    "",
  ].join("\n");
  const options = { name: "app", className: "AppCore", grants: [], source: "core/index.ts" };
  let files: Record<string, string> = {};
  let found: ReturnType<typeof check> | undefined;
  expect(
    await problemsIn(source, (project) => {
      found = check(project);
      files = {
        swift: swiftFile(found, { ...options, module: "AppCoreC" }),
        kotlin: kotlinFile(found, { ...options, namespace: "x.y" }),
        csharp: csharpFile(found, { ...options, namespace: "X" }),
        rust: rustFile(found, options),
      };
    }),
  ).toEqual([]);
  const initial = (name: string) => found!.states.find((value) => value.name === name)?.initial;
  expect(initial("loading")).toBe("true");
  expect(initial("statuses")).toBeUndefined();
  expect(initial("listed")).toBe('[{"status":"todo","label":"To do"}]');
  expect(initial("later")).toBeUndefined();
  expect(found!.states.find((value) => value.name === "listed")?.sample).toBe(initial("listed"));
  expect(files.swift).toContain('self.loading = try! Engine.decode(Bool.self, ##"true"##)');
  expect(files.swift).toContain('self.title = try! Engine.decode(String.self, ##""Notes""##)');
  expect(files.swift).not.toContain("self.empty = try!");
  expect(files.kotlin).toContain('_loading.value = Engine.decode("true")');
  expect(files.csharp).toContain('Receive(Engine.ValueKind.State, "title", "\\"Notes\\"", 0);');
  expect(files.rust).toContain('if let Ok(initial) = tscore::decode(r#"true"#) {');
});

test("eval and new Function in the core, which would throw at run time", async () => {
  const source =
    "export async function run(code: string): Promise<number> {\n  return (eval(code) as number) + (new Function(code) as () => number)();\n}\n";
  expect(await problemsIn(source)).toEqual([
    "core/index.ts:2 core-eval with a fix",
    "core/index.ts:2 core-eval with a fix",
  ]);
});

test("type errors, when they keep the surface from being read", async () => {
  expect(
    await problemsIn("export async function load(): Promise<Missing> {\n  return 1 as never;\n}\n"),
  ).toEqual(["core/index.ts:1 TS2304"]);
});

test.skipIf(!existsSync(installedScriptc) && !process.env.TSCORE_SCRIPTC)(
  "type errors from scriptc as it compiles, under the app's tsconfig",
  async () => {
    const source =
      "export async function first(list: number[]): Promise<number> {\n  const n: number = list[0];\n  return n;\n}\n";
    const tsconfig =
      '{ "compilerOptions": { "strict": true, "noUncheckedIndexedAccess": true, "module": "esnext", "moduleResolution": "bundler", "noEmit": true } }';
    expect(
      await problemsIn(source, async (project) => checkCompiles(project, check(project)), {
        "tsconfig.json": tsconfig,
      }),
    ).toEqual(["core/index.ts:2 SC0001 with a fix"]);
  },
);

test.skipIf(!existsSync(installedScriptc) && !process.env.TSCORE_SCRIPTC)(
  "a surface problem and what scriptc can't compile, in one check",
  async () => {
    const source =
      "export function sync(): number {\n  return 1;\n}\nexport async function first(): Promise<number> {\n  const handler: ProxyHandler<{ a: number }> = { get: () => 2 };\n  return new Proxy({ a: 1 }, handler).a;\n}\n";
    expect(await problemsIn(source, checkedOrAll)).toEqual([
      "core/index.ts:1 surface-sync-function",
      "core/index.ts:5 SC2020 with a fix",
      "core/index.ts:6 SC2004 with a fix",
    ]);
  },
);

test.skipIf(!existsSync(installedScriptc) && !process.env.TSCORE_SCRIPTC)(
  "what scriptc can't compile, found by check without compiling",
  async () => {
    const source =
      "export async function first(): Promise<number> {\n  const handler: ProxyHandler<{ a: number }> = { get: () => 2 };\n  return new Proxy({ a: 1 }, handler).a;\n}\n";
    expect(
      await problemsIn(source, async (project) => checkCompiles(project, check(project))),
    ).toEqual(["core/index.ts:2 SC2020 with a fix", "core/index.ts:3 SC2004 with a fix"]);
  },
);

test.skipIf(!existsSync(installedScriptc) && !process.env.TSCORE_SCRIPTC)(
  "packages take tscore's web functions, Node's names, their browser builds, and compile from UMD",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "tscore-packages-"));
    const files: Record<string, string> = {
      "package.json": '{ "name": "app", "type": "module" }',
      "core/index.ts":
        'import { wait } from "waiter";\nimport { id } from "old-cjs";\nimport { twice } from "old-umd";\nexport async function run(): Promise<string> {\n  await wait();\n  return twice(id());\n}\n',
      "node_modules/old-umd/package.json":
        '{ "name": "old-umd", "main": "node.js", "browser": "umd.js", "types": "index.d.ts" }',
      "node_modules/old-umd/index.d.ts": "export function twice(text: string): string;\n",
      "node_modules/old-umd/node.js":
        'const { Readable } = require("node:stream");\nexports.twice = (text) => Readable.from([text, text]).read();\n',
      "node_modules/old-umd/umd.js":
        '(function (root, factory) {\n  if (typeof define === "function" && define.amd) define([], factory);\n  else if (typeof module === "object" && module.exports) module.exports = factory();\n  else root.oldUmd = factory();\n})(this, function () {\n  var root = typeof global == "object" && global ? global : {};\n  /**\n   * @param {string} text\n   * @returns {Function}\n   */\n  function repeat(text) {\n    return function () { return text + text; };\n  }\n  return { twice: function (text) { return repeat(text)() + (root ? "" : "?"); } };\n});\n',
      "node_modules/waiter/package.json":
        '{ "name": "waiter", "type": "module", "types": "./index.d.ts", "exports": { ".": { "types": "./index.d.ts", "browser": "./browser.js", "default": "./node.js" } } }',
      "node_modules/waiter/index.d.ts": "export function wait(): Promise<void>;\n",
      "node_modules/waiter/browser.js":
        "export function wait() {\n  return new Promise((done) => (globalThis.performance.now() > 0 ? setTimeout : globalThis.setImmediate)(done, 1));\n}\n",
      "node_modules/waiter/node.js":
        'import { setTimeout } from "node:timers/promises";\nexport const wait = () => setTimeout(1);\n',
      "node_modules/old-cjs/package.json":
        '{ "name": "old-cjs", "main": "index.js", "types": "index.d.ts" }',
      "node_modules/old-cjs/index.d.ts": "export function id(): string;\n",
      "node_modules/old-cjs/index.js":
        '"use strict";\nconst env = (typeof process == "object" && process ? process : {}).env ?? {};\nexports.id = () => (env.NODE_ENV === "development" ? "dev-" : "") + crypto.randomUUID();\n',
    };
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      symlinkSync(join(import.meta.dirname, ".."), join(root, "node_modules", "tscore"));
      const project = loadProject(root);
      await checkCompiles(project, check(project));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a sample named by shorthand, and other options that must be written out", async () => {
  const source = (option: string) =>
    [
      'import { state } from "tscore";',
      'const sample = ["Oat milk"];',
      "const keep = true;",
      `export const notes = state<string[]>([], { ${option} });`,
      "",
    ].join("\n");
  let found: ReturnType<typeof check> | undefined;
  expect(await problemsIn(source("sample"), (project) => (found = check(project)))).toEqual([]);
  expect(found!.states[0]?.sample).toBe('["Oat milk"]');
  expect(await problemsIn(source("keep"))).toEqual(["core/index.ts:4 surface-options"]);
  expect(await problemsIn(source("sample").replace("const sample", "let sample"))).toEqual([
    "core/index.ts:4 surface-sample",
  ]);
});

test("samples for previews, read as JSON", () => {
  expect(surface.states.find((value) => value.name === "notes")?.sample).toBe(
    '[{"id":"1","title":"Milk","done":false}]',
  );
  const model = surface.models[0]!;
  expect(
    Object.fromEntries(
      model.values
        .filter((value) => value.sample)
        .map((value) => [value.name, JSON.parse(value.sample!)]),
    ),
  ).toEqual({
    text: "Mi",
    view: { type: "list", rows: [{ id: "1", title: "Milk", done: false }], count: 1 },
  });
});
