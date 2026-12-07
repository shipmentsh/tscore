// During npm pack, points each export at its compiled file in dist/ (keeping "scriptc" on src/, so a native build
// still compiles the source), then restores package.json. Each .mjs has its .d.mts beside it, so no "types" condition.
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Exports = Record<string, string | Record<string, string>>;

const compiled = (path: string) => path.replace(/^\.\/src\/(.+)\.ts$/, "./dist/runtime/$1.mjs");

/** package.json's text with its exports switched to the compiled files. */
export function withPackedExports(manifestText: string): string {
  const manifest = JSON.parse(manifestText) as { exports: Exports };
  manifest.exports = Object.fromEntries(
    Object.entries(manifest.exports).map(([key, value]) => {
      const source = typeof value === "string" ? value : value["default"]!;
      if (!source.startsWith("./src/")) return [key, source];
      const scriptc = typeof value === "string" ? value : (value["scriptc"] ?? source);
      return [key, { scriptc, default: compiled(source) }];
    }),
  );
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const dir = import.meta.dirname;
const manifest = join(dir, "package.json");
const backup = join(dir, ".package.json.bak");
const readme = join(dir, "README.md");

function restore(): void {
  if (existsSync(backup)) {
    copyFileSync(backup, manifest);
    rmSync(backup, { force: true });
  }
  rmSync(readme, { force: true });
}

function pack(): void {
  // A backup left by a pack that failed is the source package.json, so it isn't replaced.
  if (!existsSync(backup)) copyFileSync(manifest, backup);
  const packed = withPackedExports(readFileSync(backup, "utf8"));
  try {
    for (const value of Object.values((JSON.parse(packed) as { exports: Exports }).exports)) {
      const file = typeof value === "string" ? value : value["default"]!;
      for (const required of [file, file.replace(/\.mjs$/, ".d.mts")])
        if (!existsSync(join(dir, required)))
          throw new Error(`missing ${required}: run bun run build before packing`);
    }
    copyFileSync(join(dir, "..", "..", "README.md"), readme);
    writeFileSync(manifest, packed);
  } catch (error) {
    restore();
    throw error;
  }
}

// Only when run, as prepack and postpack do, not when test/pack.ts imports it.
if (process.argv[1] === import.meta.filename) {
  if (process.argv[2] === "pack") pack();
  else if (process.argv[2] === "restore") restore();
}
