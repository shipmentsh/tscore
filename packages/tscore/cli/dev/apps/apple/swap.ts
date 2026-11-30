// Swapping a running Apple app's Swift: what it was built from, and the patches of what a save changed.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { changesIn, followBodies, modulesOf, type SwiftFile } from "../../swift/file.ts";
import { patch } from "../../swift/patch.ts";
import { readSwift } from "../../swift/read.ts";
import type { Context, Open } from "../open.ts";
import { shellWords, type Built } from "./xcode.ts";

/** Swaps what the saved files changed, or says why the app has to be built. */
export async function swapApple(
  { post }: Context,
  open: Open,
  saved: string[],
  started: number,
): Promise<string | undefined> {
  const { swap: into } = open;
  if (!into) return `${basename(saved[0]!)} changed`;
  const changed: SwiftFile[] = [];
  for (const path of saved) {
    const file = open.files.get(path);
    // A file written beside another and moved over it comes and goes.
    if (!file && !existsSync(path)) continue;
    if (!file || !existsSync(path)) return `${basename(path)} changed`;
    const text = readFileSync(path, "utf8");
    if (text === open.texts.get(path)) continue;
    open.texts.set(path, text);
    const now = await readSwift(path, text, file.swiftc);
    if (!now) return `${basename(path)} changed`;
    if ("errors" in now) {
      console.error(now.errors);
      return;
    }
    const same = JSON.stringify([...now.members]) === JSON.stringify([...file.now.members]);
    if (same && now.rest === file.now.rest) continue;
    file.now = now;
    const why = changesIn(file);
    if (why) return why;
    changed.push(file);
  }
  if (changed.length === 0) return;
  const number = ++open.patches;
  const made = await Promise.all(
    modulesOf(changed).map((module) => patch(module, into.folder, number)),
  );
  for (const each of made)
    // Xcode says what's wrong in the app's own terms, or builds what a patch can't hold.
    if ("errors" in each)
      return `${changed.map(({ file }) => basename(file)).join(", ")} can't be swapped`;
    else {
      const line = JSON.stringify({ op: "swap", path: putIn(into.resources, each.library) });
      post({ type: "swap", into: into.resources, line, all: false, started });
    }
}

/** Reads the files the app was built from, and puts a library in it that has every view follow swaps. */
export async function prepareSwaps(open: Open, { app, swiftc }: Built, folder: string) {
  for (const command of swiftc) await readModule(open, command);
  if (open.files.size === 0) return undefined;
  const contents = join(app, "Contents", "Resources");
  const resources = existsSync(join(app, "Contents")) ? contents : app;
  for (const last of [folder, join(resources, "tscore")])
    rmSync(last, { recursive: true, force: true });
  for (const file of open.files.values()) followBodies(file);
  const views = [...open.files.values()].filter((file) => file.replaced.size > 0);
  await Promise.all(modulesOf(views).map((module) => putFollower(module, folder, resources)));
  return { folder, resources };
}

/** Reads the files of one module that the build compiled. */
async function readModule(open: Open, command: string[]) {
  const list = command.find((word) => word.startsWith("@") && word.endsWith(".SwiftFileList"));
  const sources = (list ? shellWords(readFileSync(list.slice(1), "utf8")) : [])
    .filter((file) => existsSync(file))
    .map((file) => realpathSync(file))
    .filter((file) => open.texts.has(file));
  await Promise.all(
    sources.map(async (file) => {
      const built = await readSwift(file, open.texts.get(file)!, command);
      if (built && !("errors" in built))
        open.files.set(file, { file, swiftc: command, built, now: built, replaced: new Set() });
    }),
  );
}

/** A module's views made to follow swaps, in a library in the app. A file whose views can't follow is left as it was built. */
async function putFollower(module: SwiftFile[], folder: string, resources: string) {
  let files = module;
  while (files.length > 0) {
    const made = await patch(files, folder, 0);
    if ("library" in made) return putIn(resources, made.library);
    if (made.files.length === 0) break;
    files = files.filter(({ file }) => !made.files.includes(file));
  }
}

/** Puts a library where the app loads them from. */
function putIn(resources: string, library: string): string {
  const path = join(resources, "tscore", basename(library));
  mkdirSync(dirname(path), { recursive: true });
  cpSync(library, path);
  return path;
}
