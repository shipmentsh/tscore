// tscore's Vite plugin names each kept state of a core as the app is built.
import { parseAst } from "vite-plus";
import { expect, test } from "vite-plus/test";

import { tscore } from "../cli/vite.ts";

function transform(code: string): string | null {
  const hook = tscore().transform as (code: string, id: string) => { code: string } | null;
  return hook.call({ parse: parseAst }, code, "/app/core/index.ts")?.code ?? null;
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
