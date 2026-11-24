#!/usr/bin/env node
// The tscore command: checks and compiles a core, writes its native APIs, and talks to its running debug app.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

import {
  allTargets,
  androidNdk,
  BuildError,
  buildAppCore,
  check,
  checkCompiles,
  fail,
  hostTarget,
  installedScriptc,
  linkAndroid,
  linkWindows,
  loadProject,
  packXCFramework,
  sourcesOf,
  reloadFolder,
  standsIn,
  ToolError,
  which,
  writeCSharp,
  writeKotlin,
  writeRust,
  writeSurface,
  writeSwift,
  type Target,
} from "./build.ts";
import { callApp } from "./control.ts";
import { dev, devCore } from "./dev.ts";
import { describe } from "./surface.ts";

const usage = `tscore: one TypeScript core, compiled to native, under SwiftUI, Compose, WinUI and GTK

  tscore dev [entry] [--ios] [--mac] [--android] [--scheme <name>] [--variant <name>] [--inspect]
                                          run the core in Node for the debug apps; on every save, start it
                                          again there, check it, run its tests in Vitest, and find what
                                          scriptc can't compile. i, m and a build and open the app on the
                                          iPhone simulator, the Mac and Android, as the flags do at start,
                                          and saves of its Swift and Kotlin swap in. --scheme and --variant
                                          pick an Xcode scheme and an Android variant, such as demoDebug.
                                          --inspect opens Node's debugger for each app's core
  tscore dev [entry] --native <target>    reload the compiled core instead, in the debug app on
                                          ios-simulator, macos or android
  tscore dev [entry] --core               run the core in Node with no app: JSON calls in, JSON lines out
  tscore check [entry] [--json]           type-check the core, read its API, and find what scriptc can't
                                          compile, with a dev build for this system (--json prints the API)
  tscore build [entry] [--target <target>]
                                          compile it for macos, ios, ios-simulator, android, windows or
                                          linux (by default, this system's own)
               [--release]                optimized, and without the grants marked // development
               [--swift <dir>]            write its Swift API into <dir>
               [--kotlin <dir> --package <name>]  write its Kotlin API into <dir>, in that package
               [--jni <dir> --package <name>]     for android: link lib<name>.so into <dir>/arm64-v8a
               [--csharp <dir> --namespace <name>]  write its C# API into <dir>, in that namespace
               [--dll <dir>]              for windows: link <name>.dll into <dir>
               [--rust <dir>]             write its Rust API, <name>_core.rs, into <dir>
               [--json]                   print the result, or every problem with its id, as JSON
  tscore generate [entry] [--swift <dir>] [--kotlin <dir> --package <name>]
                  [--csharp <dir> --namespace <name>] [--rust <dir>] [--release]
                                          write the APIs only, on any system
  tscore xcframework [entry] [--out <dir>] [--swift <dir>] [--release]
                                          every Apple slice as <Name>Core.xcframework, with its Swift
                                          API, to ship the core to apps that don't run tscore
  tscore xcode [entry] [--swift <dir>]    what an Xcode build phase runs: builds for the platform and
                                          configuration Xcode is building
  tscore cargo [entry] [--rust <dir>]     what a build.rs runs: the Rust API into OUT_DIR, the core for
                                          linux, and the cargo: lines that link it
  tscore state [name] [--android]         what the running debug app's core holds and waits on; with a
                                          name (or model.name, like 1.view), that value in full
  tscore call <fn> [args] [--model <id>] [--android]
                                          call the running debug app's core, args as a JSON array
  tscore setup                            build the pinned, patched scriptc into ~/.tscore, once per machine

The entry defaults to core/index.ts in the nearest folder with a package.json.`;

const commands = [
  "dev",
  "check",
  "build",
  "generate",
  "xcframework",
  "xcode",
  "cargo",
  "state",
  "call",
  "setup",
];

const xcodePlatforms: Record<string, Target> = {
  iphonesimulator: "ios-simulator",
  iphoneos: "ios",
  macosx: "macos",
};

const options = {
  target: { type: "string" },
  release: { type: "boolean" },
  swift: { type: "string" },
  kotlin: { type: "string" },
  package: { type: "string" },
  jni: { type: "string" },
  csharp: { type: "string" },
  namespace: { type: "string" },
  dll: { type: "string" },
  rust: { type: "string" },
  out: { type: "string" },
  native: { type: "string" },
  ios: { type: "boolean" },
  mac: { type: "boolean" },
  scheme: { type: "string" },
  variant: { type: "string" },
  inspect: { type: "boolean" },
  core: { type: "boolean" },
  json: { type: "boolean" },
  android: { type: "boolean" },
  model: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const argv = process.argv.slice(2);
const json = argv.includes("--json");

function parse() {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true });
  } catch (error) {
    return fail(
      `${(error as Error).message.split(". ")[0]}. tscore --help lists the commands and their flags.`,
      "usage",
    );
  }
}

async function main() {
  const { positionals, values } = parse();
  const [command, entry] = positionals;
  if (!command || values.help) return console.log(usage);
  if (!commands.includes(command))
    fail(`there's no tscore ${command}. tscore --help lists the commands.`, "usage");
  // Xcode and cargo say what they're building.
  const release =
    command === "xcode"
      ? process.env.CONFIGURATION === "Release"
      : command === "cargo"
        ? process.env.PROFILE === "release"
        : Boolean(values.release);

  if (command === "setup") {
    const sh =
      which("sh") ?? fail("tscore setup needs sh: on Windows, run it from Git Bash", "setup");
    if (
      spawnSync(sh, [join(import.meta.dirname, "..", "scriptc", "setup.sh"), installedScriptc], {
        stdio: "inherit",
        env: { ...process.env, ANDROID_NDK_ROOT: androidNdk() },
      }).status !== 0
    )
      fail("scriptc didn't build; the lines above say why", "setup");
    return console.log(`scriptc is in ${installedScriptc}`);
  }
  if (command === "state" || command === "call")
    return console.log(await control(command, positionals.slice(1), values));
  if (command === "dev") {
    if (values.core) return devCore(process.cwd(), entry);
    if (
      values.native !== undefined &&
      values.native !== "ios-simulator" &&
      values.native !== "macos" &&
      values.native !== "android"
    )
      fail(`--native is ios-simulator, macos or android, not ${values.native}`, "usage");
    const open = (["ios", "mac", "android"] as const).filter((kind) => values[kind]);
    if (values.native && open.length > 0)
      fail(
        "--native reloads an app you opened yourself: leave out --ios, --mac and --android",
        "usage",
      );
    if (values.native && values.inspect)
      fail("--inspect debugs the core in Node: leave out --native", "usage");
    return dev(process.cwd(), entry, values.native, open, values);
  }

  const project = loadProject(process.cwd(), entry);
  const building = targetOf(command, values.target);
  // scriptc reports type errors as it compiles the core, which every command does but generate and a stand-in's build.
  const surface = check(
    project,
    command === "generate" || (building !== undefined && standsIn(project, building, !release)),
  );
  writeSurface(project, surface);
  if (command === "check") {
    const warnings = await checkCompiles(project, surface);
    if (values.json) return console.log(JSON.stringify({ ...surface, warnings }, null, 2));
    if (warnings.length > 0) console.error(describe(warnings, "warning"));
    return console.log(
      `${project.className}: ${surface.functions.length} functions, ${surface.states.length} states, ${surface.events.length} events, ${surface.models.length} screen models`,
    );
  }
  if (command === "generate") {
    if (!values.swift && !values.kotlin && !values.csharp && !values.rust)
      fail(
        "tscore generate needs --swift, --kotlin, --csharp or --rust: the folders to write the APIs into",
        "usage",
      );
    if (values.swift) console.log(writeSwift(project, surface, values.swift, !release));
    if (values.kotlin)
      console.log(
        writeKotlin(
          project,
          surface,
          values.kotlin,
          values.package ??
            fail("--kotlin needs --package, the Kotlin package for the API", "usage"),
          !release,
        ),
      );
    if (values.csharp)
      console.log(
        writeCSharp(
          project,
          surface,
          values.csharp,
          values.namespace ??
            fail("--csharp needs --namespace, the C# namespace for the API", "usage"),
          !release,
        ),
      );
    if (values.rust) console.log(writeRust(project, surface, values.rust, !release));
    return;
  }
  if (command === "build") {
    const target = (values.target ?? hostTarget) as Target;
    if (!allTargets.includes(target))
      fail(`--target is ${allTargets.join(", ")}, not ${target}`, "usage");
    if ((values.kotlin || values.jni) && !values.package)
      fail("--kotlin and --jni need --package, the Kotlin package for the API", "usage");
    if (values.jni && target !== "android") fail("--jni is for --target android", "usage");
    if (values.csharp && !values.namespace)
      fail("--csharp needs --namespace, the C# namespace for the API", "usage");
    if (values.dll && target !== "windows") fail("--dll is for --target windows", "usage");
    if (values.swift) writeSwift(project, surface, values.swift, !release);
    if (values.kotlin) writeKotlin(project, surface, values.kotlin, values.package!, !release);
    if (values.csharp) writeCSharp(project, surface, values.csharp, values.namespace!, !release);
    if (values.rust) writeRust(project, surface, values.rust, !release);
    const archive = await buildAppCore(project, surface, target, !release);
    const out = values.jni
      ? await linkAndroid(project, archive, values.jni, values.package!, !release)
      : values.dll
        ? await linkWindows(project, archive, values.dll, !release)
        : archive;
    const bytes = statSync(out).size;
    if (json) return console.log(JSON.stringify({ ok: true, target, out, bytes }));
    console.error(
      `${project.name}: ${(bytes / 1024).toFixed(0)} KB ${values.jni || values.dll ? "library" : "archive"} for ${target}${release ? "" : " (dev)"}`,
    );
    return console.log(out);
  }
  if (command === "xcframework") {
    const framework = await packXCFramework(project, surface, values.out ?? ".", !release);
    if (values.swift) writeSwift(project, surface, values.swift, !release);
    return console.log(framework);
  }
  if (command === "xcode") {
    writeSwift(
      project,
      surface,
      values.swift ?? join(process.env.SRCROOT ?? ".", process.env.TARGET_NAME ?? "", "Generated"),
      !release,
    );
    await buildAppCore(project, surface, building!, !release);
    return;
  }
  writeRust(
    project,
    surface,
    values.rust ??
      process.env.OUT_DIR ??
      fail("tscore cargo runs in a build.rs, where cargo sets OUT_DIR", "usage"),
    !release,
  );
  const archive = await buildAppCore(project, surface, "linux", !release);
  console.log(`cargo:rustc-link-search=native=${dirname(archive)}`);
  console.log(`cargo:rustc-link-lib=static=${basename(archive).replace(/^lib|\.a$/g, "")}`);
  console.log("cargo:rustc-link-lib=m");
  const sources = sourcesOf(project);
  if (!release) {
    // Cargo takes a file that isn't there as changed.
    const marker = join(reloadFolder(project), "dev");
    mkdirSync(dirname(marker), { recursive: true });
    if (!existsSync(marker)) writeFileSync(marker, "");
    sources.push(marker);
  }
  for (const file of sources) console.log(`cargo:rerun-if-changed=${file}`);
}

/** The target an app's build is for. */
function targetOf(command: string, target: string | undefined): Target | undefined {
  if (command === "cargo") return "linux";
  if (command === "build") return (target ?? hostTarget) as Target;
  if (command !== "xcode") return undefined;
  const platform =
    process.env.PLATFORM_NAME ??
    fail("tscore xcode runs in an Xcode Run Script phase, where Xcode sets PLATFORM_NAME", "usage");
  return (
    xcodePlatforms[platform] ??
    fail(
      `tscore builds for iphoneos, iphonesimulator and macosx, not the Xcode platform ${platform}`,
      "target",
    )
  );
}

/** tscore state and tscore call: one call to the running debug app's core, its JSON reply indented. */
async function control(
  command: "state" | "call",
  [first, second]: string[],
  values: { model?: string; android?: boolean },
): Promise<string> {
  const project = loadProject(process.cwd());
  const android = Boolean(values.android);
  if (command === "state")
    return indent(
      await callApp(project, "tscore.state", JSON.stringify(first ? [first] : []), 0, android),
    );
  const name =
    first ??
    fail("tscore call needs a function's name, like tscore call greet '[\"Ada\"]'", "usage");
  const args = second ?? "[]";
  if (!isJsonArray(args))
    fail(`tscore call takes its args as a JSON array, like '["Ada", 2]', not ${args}`, "usage");
  const model = Number(values.model ?? 0);
  if (!Number.isInteger(model) || model < 0)
    fail(`--model is a screen model's id, a whole number, not ${values.model}`, "usage");
  return indent(await callApp(project, name, args, model, android));
}

function isJsonArray(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

const indent = (reply: string) => JSON.stringify(JSON.parse(reply), null, 2);

/** Prints what went wrong, as one JSON line with --json, and exits 1. */
function report(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    const problems =
      error instanceof BuildError
        ? error.problems
        : [{ id: error instanceof ToolError ? error.id : "internal", message }];
    console.log(JSON.stringify({ ok: false, problems }));
  } else console.error(message);
  process.exit(1);
}

await main().catch(report);
