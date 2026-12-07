// Checks the packed packages from a real node_modules, where workspace links hide broken paths and raw .ts exports:
// 1. Plain Node 24 imports of every subpath (including tscore/node) under both "tscore" and "@shipmentsh/tscore".
// 2. Strict TypeScript consumer check (exactOptionalPropertyTypes, noUnusedLocals, allowImportingTsExtensions: false).
// 3. Shared runtime state across tscore, tscore/react, and tscore/node (no duplicate module copies).
// 4. The "scriptc" export condition resolves to src/*.ts (and compiles via scriptc when installed).
// 5. The browser worker imports nothing, so bundlers need no sqlite-wasm, and every file it loads by URL is beside it.
// 6. create-tscore scaffolds a clean web-only app.
// Run after both packages are built.
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { withPackedExports } from "../pack-exports.ts";

const packages = resolve(import.meta.dirname, "../..");
const repoRoot = resolve(packages, "..");
const temp = mkdtempSync(join(tmpdir(), "tscore-pack-"));
const node = (args: string[], cwd = temp) =>
  execFileSync(process.execPath, args, { cwd, encoding: "utf8" });

function linkDep(name: string, targetRoot: string): void {
  const src = [
    join(packages, "tscore", "node_modules", name),
    join(repoRoot, "node_modules", name),
  ].find((candidate) => existsSync(candidate));
  if (!src) return;
  const into = join(targetRoot, "node_modules", name);
  mkdirSync(dirname(into), { recursive: true });
  symlinkSync(realpathSync(src), into, "junction");
}

function stagePackedTscore(targetRoot: string, installName: string): void {
  const tscore = join(packages, "tscore");
  const manifestText = readFileSync(join(tscore, "package.json"), "utf8");
  const { files } = JSON.parse(manifestText) as { files: string[] };
  const into = join(targetRoot, "node_modules", installName);
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, "package.json"), withPackedExports(manifestText));
  for (const file of files.filter((each) => existsSync(join(tscore, each))))
    cpSync(join(tscore, file), join(into, file), { recursive: true });
}

function canReadScriptc(): boolean {
  if (process.env.TSCORE_SCRIPTC) return true;
  try {
    accessSync(join(homedir(), ".tscore", "scriptc-0.5.1", "built"), constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

try {
  const tscore = join(packages, "tscore");
  const { dependencies } = JSON.parse(readFileSync(join(tscore, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  for (const name of [...Object.keys(dependencies), "react", "@types/react", "@types/node"])
    linkDep(name, temp);

  for (const name of ["tscore", "@shipmentsh/tscore"]) {
    stagePackedTscore(temp, name);

    // 5. The browser worker stands alone.
    const browser = join(temp, "node_modules", name, "dist", "runtime", "browser");
    const worker = readFileSync(join(browser, "worker.mjs"), "utf8");
    if (/^\s*(import|export)\b[^\n]*\bfrom\s*["']/m.test(worker))
      throw new Error("the browser worker imports a package");
    for (const [, file] of worker.matchAll(/new URL\("([^"]+)", import\.meta\.url\)/g))
      if (!existsSync(join(browser, file!)))
        throw new Error(`the browser worker loads missing ${file}`);

    // 1. Plain Node 24 imports of every subpath + shared runtime state check.
    node([
      "--input-type=module",
      "-e",
      `
      import { createElement } from "react";
      const base = await import("${name}");
      const react = await import("${name}/react");
      const nat = await import("${name}/native");
      const web = await import("${name}/web");
      const { NodeHost } = await import("${name}/node");
      const testing = await import("${name}/testing");
      const { tscore } = await import("${name}/vite");
      if (typeof base.state !== "function") throw new Error("missing state");
      if (typeof react.useValue !== "function") throw new Error("missing useValue");
      if (typeof nat.sqlite?.open !== "function") throw new Error("missing sqlite");
      if (typeof web.fetch !== "function") throw new Error("missing web.fetch");
      if (typeof testing.reset !== "function") throw new Error("missing testing.reset");
      if (tscore().name !== "tscore") throw new Error("bad vite plugin");

      // Shared runtime between tscore and tscore/node: expose.call must be reachable through NodeHost.
      base.expose.call("ping", async () => JSON.stringify("pong"), "parallel");
      const host = new NodeHost({});
      globalThis.send = (message) => host.handle(JSON.parse(message));
      const reply = await host.call("ping");
      if (reply !== '"pong"') throw new Error("tscore and tscore/node do not share runtime state");

      // Shared runtime between tscore and tscore/react: whileOpening/onCleanup inside useModel (SSR path).
      let cleaned = 0;
      const count = base.state(1);
      const { renderToStaticMarkup } = await import(${JSON.stringify(
        pathToFileURL(realpathSync(join(tscore, "node_modules/react-dom/server.js"))).href,
      )});
      function Screen() {
        const model = react.useModel(() => {
          base.onCleanup(() => { cleaned += 1; });
          return { doubled: base.derived(() => count.get() * 2) };
        });
        return createElement("span", null, react.useValue(model.doubled));
      }
      const html = renderToStaticMarkup(createElement(Screen));
      if (html !== "<span>2</span>" || cleaned !== 1)
        throw new Error(\`tscore and tscore/react do not share runtime state: \${html} cleaned=\${cleaned}\`);
      `,
    ]);
  }

  // 2. Strict TypeScript consumer check with exactOptionalPropertyTypes, noUnusedLocals, and no allowImportingTsExtensions.
  const consumer = join(temp, "consumer");
  mkdirSync(consumer, { recursive: true });
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  writeFileSync(
    join(consumer, "index.ts"),
    [
      'import { derived, onCleanup, state } from "tscore";',
      'import { sqlite } from "tscore/native";',
      'import { NodeHost } from "tscore/node";',
      'import { useModel, useValue } from "tscore/react";',
      'import { reset } from "tscore/testing";',
      'import { tscore } from "tscore/vite";',
      'import { state as scopedState } from "@shipmentsh/tscore";',
      'import { tscore as scopedVite } from "@shipmentsh/tscore/vite";',
      "",
      "export const count = state(1);",
      "export const doubled = derived(() => count.get() * 2);",
      "export const other = scopedState('ok');",
      "export const host = new NodeHost({});",
      "export const plugins = [tscore(), scopedVite()];",
      "export function check(x: boolean) {",
      "  reset();",
      "  if (x) void sqlite.open('app:/a.db');",
      "  return useModel(() => {",
      "    onCleanup(() => {});",
      "    return { v: useValue(doubled) };",
      "  });",
      "}",
      "",
    ].join("\n"),
  );
  node([
    "--input-type=module",
    "-e",
    `
    import { createProgram, ts } from ${JSON.stringify(
      pathToFileURL(join(temp, "node_modules/tscore/dist/syntax.mjs")).href,
    )};
    for (const [module, moduleResolution] of [
      [ts.ModuleKind.ESNext, ts.ModuleResolutionKind.Bundler],
      [ts.ModuleKind.NodeNext, ts.ModuleResolutionKind.NodeNext],
    ]) {
      const program = createProgram(${JSON.stringify(consumer)}, ${JSON.stringify(join(consumer, "index.ts"))}, {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        allowImportingTsExtensions: false,
        skipLibCheck: true,
        noEmit: true,
        target: ts.ScriptTarget.ESNext,
        module,
        moduleResolution,
        types: ["node"],
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      if (diagnostics.length > 0) {
        const text = diagnostics.map((d) => \`\${d.file?.fileName ?? "tsconfig"}:\${d.pos ?? 0} \${ts.flattenDiagnosticMessageText(d, " ")}\`).join("\\n");
        throw new Error(\`Strict consumer typecheck failed (\${moduleResolution}):\\n\${text}\`);
      }
      // Verify consumer resolved compiled .d.mts, NOT raw src/*.ts.
      const tscoreFiles = program.getSourceFiles().filter((f) => f.fileName.includes("/node_modules/tscore/"));
      if (tscoreFiles.length === 0 || tscoreFiles.some((f) => f.fileName.endsWith(".ts"))) {
        throw new Error(\`Consumer resolved raw .ts instead of .d.mts: \${tscoreFiles.map((f) => f.fileName).join(", ")}\`);
      }
    }
    `,
  ]);

  // 3. Verify "scriptc" export condition reaches src/*.ts under both names, and compiles with scriptc when available.
  const hasCompiler = canReadScriptc();
  for (const name of ["tscore", "@shipmentsh/tscore"]) {
    const app = join(temp, `app-${name.replace(/[^a-z]/g, "")}`);
    mkdirSync(join(app, "core"), { recursive: true });
    stagePackedTscore(app, name);
    for (const dep of Object.keys(dependencies)) linkDep(dep, app);
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "scratch", private: true, type: "module" }),
    );
    writeFileSync(
      join(app, "core", "index.ts"),
      [
        `import { derived, state } from "${name}";`,
        "export const count = state(1, { keep: true });",
        "export const doubled = derived(() => count.get() * 2);",
        "export async function bump(): Promise<number> {",
        "  count.set(count.get() + 1);",
        "  return count.get();",
        "}",
        "",
      ].join("\n"),
    );

    // Prove the CLI's project/surface/stage pipeline resolves the "scriptc" condition to src/*.ts.
    node([
      "--input-type=module",
      "-e",
      `
      import { loadProject } from ${JSON.stringify(
        pathToFileURL(join(app, "node_modules", name, "dist/build/project.mjs")).href,
      )};
      import { check } from ${JSON.stringify(
        pathToFileURL(join(app, "node_modules", name, "dist/build/check.mjs")).href,
      )};
      import { stage } from ${JSON.stringify(
        pathToFileURL(join(app, "node_modules", name, "dist/build/stage/index.mjs")).href,
      )};
      const project = loadProject(${JSON.stringify(app)});
      const surface = check(project);
      if (surface.states.length !== 2 || surface.functions.length !== 1)
        throw new Error("unexpected surface for ${name}: " + JSON.stringify(surface));
      const resolved = project.program.getSourceFiles().find((f) => f.fileName.endsWith("/src/index.ts"));
      if (!resolved) throw new Error("scriptc condition did not resolve ${name} to src/index.ts");
      stage(project, surface, false);
      `,
    ]);

    if (hasCompiler) {
      node([join(app, "node_modules", name, "dist/index.mjs"), "check"], app);
    }
  }

  // The CLI runs from a real node_modules.
  node([join(temp, "node_modules/tscore/dist/index.mjs"), "--help"]);

  // 6. Verify create-tscore web-only scaffold.
  const create = join(temp, "create-tscore");
  cpSync(join(packages, "create-tscore", "dist"), join(create, "dist"), { recursive: true });
  cpSync(join(packages, "create-tscore", "package.json"), join(create, "package.json"));
  node([join(packages, "create-tscore", "stage-starter.ts"), join(create, "starters")]);
  const out = node([
    join(create, "dist/index.mjs"),
    join(temp, "app"),
    "--platforms",
    "web",
    "--no-install",
  ]);
  if (out.includes("tscore setup"))
    throw new Error("a web-only app shouldn't be told to run tscore setup");
  if (!existsSync(join(temp, "app/web/package.json")))
    throw new Error("a web-only app has no web/package.json");

  console.log(
    `ok: packages work from node_modules (${hasCompiler ? "including scriptc compile" : "scriptc check skipped: compiler not accessible here"})`,
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
