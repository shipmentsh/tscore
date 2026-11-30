import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vite-plus/test";

import { writeStage } from "../cli/build/stage/index.ts";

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
