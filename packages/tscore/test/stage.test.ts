import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { lock, tryLock } from "../cli/build/lock.ts";
import { loadProject, type Project } from "../cli/build/project.ts";
import { tsconfig } from "../cli/build/stage/configs.ts";
import { stageOf, writeStage } from "../cli/build/stage/index.ts";
import type { BuildError } from "../cli/errors.ts";

/** A project in a new folder, with tscore linked in; files are by path from the folder. */
function projectWith(
  files: Record<string, string>,
  name = "tscore",
): { root: string; project: () => Project } {
  const root = mkdtempSync(join(tmpdir(), "tscore-stage-"));
  const app = join(root, "app");
  for (const [path, text] of Object.entries({
    "app/package.json": '{ "name": "app", "type": "module" }',
    ...files,
  })) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(app, "node_modules", name, ".."), { recursive: true });
  symlinkSync(join(import.meta.dirname, ".."), join(app, "node_modules", name));
  return { root, project: () => loadProject(app) };
}

/** The problems staging finds, as file, line and id. */
function stageProblems(project: Project): string[] {
  try {
    stageOf(project, check(project), false);
    return [];
  } catch (error) {
    return (error as BuildError).problems.map(
      (problem) => `${problem.file.slice(project.root.length - 3)}:${problem.line} ${problem.id}`,
    );
  }
}

test("clearing the stage leaves the folders its links lead to alone", () => {
  const root = mkdtempSync(join(tmpdir(), "tscore-stage-"));
  const dir = join(root, "stage");
  const pkg = join(root, "pkg");
  const dependency = join(root, "dependency");
  mkdirSync(join(pkg, "node_modules"), { recursive: true });
  mkdirSync(dependency);
  writeFileSync(join(pkg, "index.ts"), "export {};\n");
  symlinkSync(dependency, join(pkg, "node_modules", "dependency"), "junction");

  const link = join("node_modules", "pkg");
  writeStage({
    dir,
    files: new Map([
      ["a.ts", "1"],
      ["b.ts", "2"],
    ]),
    links: new Map([[link, pkg]]),
  });
  writeStage({ dir, files: new Map([["a.ts", "3"]]), links: new Map([[link, pkg]]) });
  expect(readdirSync(dir)).toEqual(["a.ts", "node_modules"]);
  expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("3");
  writeStage({ dir, files: new Map([["a.ts", "3"]]), links: new Map() });
  expect(readdirSync(join(dir, "node_modules"))).toEqual([]);
  expect(readdirSync(pkg)).toEqual(["index.ts", "node_modules"]);
  expect(readdirSync(join(pkg, "node_modules"))).toEqual(["dependency"]);
});

test("the stage's tsconfig keeps the core's libs and import paths, written from the project root", () => {
  const written = JSON.parse(
    tsconfig(
      {
        strict: true,
        lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
        paths: { "@lib/*": ["./src/lib/*"], uqr: ["../../events/node_modules/uqr"] },
        pathsBasePath: "/work/app/config",
      } as Parameters<typeof tsconfig>[0],
      "/work/app",
    ),
  ) as { compilerOptions: { lib: string[]; paths: Record<string, string[]> } };
  expect(written.compilerOptions.lib).toEqual(["es2022", "dom"]);
  expect(written.compilerOptions.paths).toEqual({
    "@lib/*": ["./config/src/lib/*"],
    uqr: ["/work/events/node_modules/uqr"],
  });
});

test("a core file outside the project's folder is refused, not left out", () => {
  const { root, project } = projectWith({
    "shared.ts": "export const two = 2;\n",
    "app/core/index.ts":
      'import { two } from "../../shared.ts";\nexport async function load(): Promise<number> {\n  return two;\n}\n',
  });
  try {
    expect(stageProblems(project()).map((problem) => problem.split(" ")[1])).toEqual([
      "outside-root",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a native interface may be exported by name after it's declared, and must be exported", () => {
  const core = (exported: string) =>
    [
      'import { native } from "tscore";',
      "interface Haptics {",
      "  vibrate(ms: number): void;",
      "}",
      exported,
      'const haptics = native<Haptics>("haptics");',
      "export async function buzz(): Promise<void> {",
      "  haptics.vibrate(10);",
      "}",
      "",
    ].join("\n");
  for (const [exported, problems] of [
    ["export { Haptics };", []],
    ["export type { Haptics as Buzzer };", ["app/core/index.ts:2 native-export"]],
  ] as const) {
    const { root, project } = projectWith({ "app/core/index.ts": core(exported) });
    try {
      expect(stageProblems(project())).toEqual(problems);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("an app that installed tscore by its npm name gets that name in the stage", () => {
  const { root, project } = projectWith(
    {
      "app/core/index.ts": [
        'import { native } from "@shipmentsh/tscore";',
        "export interface Haptics {",
        "  vibrate(ms: number): void;",
        "}",
        'const haptics = native<Haptics>("haptics");',
        "export async function buzz(): Promise<void> {",
        "  haptics.vibrate(10);",
        "}",
        "",
      ].join("\n"),
    },
    "@shipmentsh/tscore",
  );
  try {
    const app = project();
    const staged = [...stageOf(app, check(app), false).files.values()];
    expect(staged.some((text) => text.includes('from "@shipmentsh/tscore"'))).toBe(true);
    expect(staged.some((text) => /from "tscore[/"]/.test(text))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("URL grants are written as URL parsers write them, so every host compares the same text", () => {
  const { root, project } = projectWith({
    "app/core/index.ts": [
      "export const grants = [",
      '  "net.fetch https://API.example.com:443/ü",',
      '  "net.fetch https://example.com",',
      '  "net.fetch https://example.org/",',
      '  "net.fetch https://example.com/v1/",',
      '  "sqlite.open notes.db",',
      "];",
      "export async function ping(): Promise<number> {",
      "  return 1;",
      "}",
      "",
    ].join("\n"),
  });
  try {
    expect(check(project()).grants.map((grant) => grant.text)).toEqual([
      "net.fetch https://api.example.com/%C3%BC",
      "net.fetch https://example.com",
      "net.fetch https://example.org",
      "net.fetch https://example.com/v1/",
      "sqlite.open notes.db",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lock left by a build that's gone is taken over, and a live one is waited for", async () => {
  const root = mkdtempSync(join(tmpdir(), "tscore-lock-"));
  const project = { root, name: "app" } as Project;
  try {
    mkdirSync(join(root, ".tscore"));
    writeFileSync(join(root, ".tscore", "lock"), "999999999");
    expect(tryLock(project)).toBeUndefined();
    const release = await lock(project);
    expect(readFileSync(join(root, ".tscore", "lock"), "utf8")).toBe(String(process.pid));
    expect(tryLock(project)).toBeUndefined();
    release();
    expect(readdirSync(join(root, ".tscore"))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
