import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { Project } from "../../../build/project.ts";
import { fail } from "../../../errors.ts";
import { run } from "../../../tools.ts";
import { errorLines } from "../../swift/errors.ts";
import { xcodeProject } from "../source.ts";
import { firstOf } from "../tool.ts";

/** An app Xcode built: where it is, the simulator it's for, and the swiftc command of each module that's in it. */
export type Built = { app: string; device: string | undefined; swiftc: string[][] };

/** Lets tscore dev swap a function's body while the app runs, and reach its private names. */
const swapFlags =
  "OTHER_SWIFT_FLAGS=$(inherited) -Xfrontend -enable-implicit-dynamic -Xfrontend -enable-private-imports";

/** Builds the app's scheme, the chosen one or the one named like its project, else its first. */
export async function buildApple(
  project: Project,
  device: string | undefined,
  folder: string,
  chosen: string | undefined,
): Promise<Built> {
  const path = xcodeProject(project)!;
  const args = (scheme: string) => [
    "xcodebuild",
    path.endsWith("xcworkspace") ? "-workspace" : "-project",
    path,
    "-scheme",
    scheme,
    "-configuration",
    "Debug",
    "-destination",
    device ? `platform=iOS Simulator,id=${device}` : `platform=macOS,arch=${process.arch}`,
    "-derivedDataPath",
    folder,
    swapFlags,
    // A hardened Mac app loads only code its own team signed, and a swapped view isn't.
    ...(device ? [] : ["ENABLE_HARDENED_RUNTIME=NO"]),
    "build",
  ];
  let scheme = chosen ?? basename(path).replace(/\.\w+$/, "");
  let { code, output, stdout } = await run(args(scheme));
  if (code !== 0 && !chosen && /does not contain a scheme/.test(output)) {
    const first = await firstScheme(args(scheme).slice(1, 3));
    if (first) ({ code, output, stdout } = await run(args((scheme = first))));
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "build.log"), output);
  if (code !== 0) {
    const errors = firstOf(errorLines(output)) || /^xcodebuild: error: .*/m.exec(output)?.[0];
    fail(errors || `xcodebuild failed: see ${join(folder, "build.log")}`, "app");
  }
  const products = join(folder, "Build", "Products", device ? "Debug-iphonesimulator" : "Debug");
  const apps = globSync("*.app", { cwd: products });
  const app = apps.length > 1 ? await productOf(args(scheme)) : apps[0];
  if (!app) fail(`xcodebuild made no app in ${products}`, "app");
  return {
    app: join(products, app),
    device,
    swiftc: swiftcOf(folder, stdout, basename(app, ".app"), products),
  };
}

async function firstScheme(project: string[]): Promise<string | undefined> {
  const { stdout } = await run(["xcodebuild", "-list", "-json", ...project]);
  const list = JSON.parse(stdout) as Record<string, { schemes?: string[] }>;
  return (list.project ?? list.workspace)?.schemes?.[0];
}

/** The app a scheme builds, when there are more. */
async function productOf(build: string[]): Promise<string | undefined> {
  const { stdout } = await run([...build.slice(0, -1), "-showBuildSettings", "-json"]);
  const targets = JSON.parse(stdout) as { buildSettings: Record<string, string> }[];
  return targets
    .map(({ buildSettings }) => buildSettings.FULL_PRODUCT_NAME)
    .find((product) => product?.endsWith(".app"));
}

/**
 * The swiftc commands of the app's own module and of the packages linked into it, from the build's log. A module this build
 * didn't compile keeps its last one.
 */
function swiftcOf(folder: string, log: string, app: string, products: string): string[][] {
  const file = join(folder, "swiftc.json");
  const modules = new Map<string, string[]>(
    existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as [string, string[]][]) : [],
  );
  for (const line of log.split("\n")) {
    const name = /\bbuiltin-SwiftDriver -- \S+swiftc (?:.* )?-module-name (\S+) /.exec(line)?.[1];
    if (name) modules.set(name, shellWords(line.slice(line.indexOf(" -- ") + 4)));
  }
  writeFileSync(file, JSON.stringify([...modules]));
  const own = app.replace(/[^A-Za-z0-9]/g, "_");
  return [...modules]
    .filter(([name]) => name === own || existsSync(join(products, `${name}.o`)))
    .map(([, words]) => words);
}

/** A command line as Xcode logs it: words with spaces escaped by backslashes. */
export function shellWords(line: string): string[] {
  return [...line.matchAll(/(?:\\.|[^\s\\])+/g)].map(([word]) => word.replace(/\\(.)/g, "$1"));
}
