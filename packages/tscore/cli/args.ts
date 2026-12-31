import { parseArgs } from "node:util";

import { fail } from "./errors.ts";

export const usage = `tscore: one TypeScript core, compiled to native, under SwiftUI, Compose, WinUI and GTK

  tscore dev [entry] [--ios] [--mac] [--android] [--both] [--scheme <name>] [--variant <name>] [--inspect]
                                          run the core in Node for the debug apps; on every save, start it
                                          again there, check it, run its tests in Vitest, and find what
                                          scriptc can't compile. i, m and a build and open the app on the
                                          iPhone simulator, the Mac and Android, as the flags do at start,
                                          and saves of its Swift and Kotlin swap in. --scheme and --variant
                                          pick an Xcode scheme and an Android variant, such as demoDebug.
                                          b or --both opens the iPhone and Android apps on one core: they
                                          show the same values, and each follows the screens the other
                                          opens. --inspect opens Node's debugger for each app's core
  tscore dev [entry] --native <target>    reload the compiled core instead, in the debug app on
                                          ios-simulator, macos or android
  tscore dev [entry] --core               run the core in Node with no app: JSON calls in, JSON lines out
  tscore check [entry] [--json]           type-check the core, read its API, and find what scriptc can't
                                          compile, with a dev build for this system (--json prints the API)
  tscore api <swift|kotlin|csharp|rust> [entry] [--package <name>] [--namespace <name>]
                                          print the core's API in that language, on any system, to read
                                          the names the app calls (the package or namespace is app unless
                                          given)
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
  tscore setup                            put the pinned, patched scriptc into ~/.tscore, once per machine:
                                          downloaded where it's prebuilt, else built

The entry defaults to core/index.ts in the nearest folder with a package.json.`;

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
  both: { type: "boolean" },
  model: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const argv = process.argv.slice(2);

/** Whether failures print as JSON, even when the flags don't parse. */
export const json = argv.includes("--json");

export function parse() {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true });
  } catch (error) {
    return fail(
      `${(error as Error).message.split(". ")[0]}. tscore --help lists the commands and their flags.`,
      "usage",
    );
  }
}

export type Values = ReturnType<typeof parse>["values"];
