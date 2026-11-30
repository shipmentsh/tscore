import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

// What tscore build reads from a core: the kitchen fixture uses every kind of export.
import { expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { checkCompiles } from "../cli/build/core.ts";
import { loadProject, type Project } from "../cli/build/project.ts";
import { installedScriptc } from "../cli/build/scriptc.ts";
import { BuildError } from "../cli/errors.ts";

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
