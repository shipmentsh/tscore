// tscore's Vite plugin names each kept state of a core as the app is built.
import { parseAst } from "vite-plus";
import { expect, test } from "vite-plus/test";

import { tscore } from "../cli/vite.ts";

function transform(code: string, id = "/app/core/index.ts"): string | null {
  return tscore().transform.call({ parse: parseAst }, code, id)?.code ?? null;
}

test("a kept state is named, and a state that isn't kept is left alone", () => {
  const code = [
    'import { state as made } from "tscore";',
    "export const notes = made([], { keep: true, sample: [] });",
    "export const draft = made('');",
    "const hidden = made(0, { keep: true });",
  ].join("\n");
  const out = transform(code) ?? "";
  expect(out).toContain('__tscoreKept("notes", notes);');
  expect(out).not.toContain('"draft"');
  expect(out).not.toContain('"hidden"');
});

test("a file without kept states, or another package's state, is unchanged", () => {
  expect(transform('import { state } from "tscore";\nexport const a = state(1);')).toBeNull();
  expect(
    transform('import { state } from "other";\nexport const a = state(1, { keep: true });'),
  ).toBeNull();
});

test("supports the scoped @shipmentsh/tscore import as well as the tscore alias", () => {
  const code = [
    'import { state } from "@shipmentsh/tscore";',
    "export const prefs = state({}, { keep: true });",
  ].join("\n");
  const out = transform(code) ?? "";
  expect(out).toContain('import { keptOnWeb as __tscoreKept } from "@shipmentsh/tscore";');
  expect(out).toContain('__tscoreKept("prefs", prefs);');
});

test("skips files inside Windows node_modules paths", () => {
  const code = 'import { state } from "tscore";\nexport const a = state(1, { keep: true });';
  expect(transform(code, "C:\\app\\node_modules\\pkg\\index.js")).toBeNull();
});
