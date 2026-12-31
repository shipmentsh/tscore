import { readFileSync } from "node:fs";
import { join } from "node:path";

import { androidDevices } from "../../android/adb.ts";
import { launchAndroid, startEmulator } from "./android/device.ts";
import { buildAndroid, watchGradle } from "./android/gradle.ts";
import { gradleMade } from "./android/swap.ts";
import { launchApple, simulator } from "./apple/launch.ts";
import { prepareSwaps } from "./apple/swap.ts";
import { buildApple } from "./apple/xcode.ts";
import { appNames, type Context, type Open } from "./open.ts";
import { sourceFiles } from "./source.ts";

/** Builds the app and opens it, ready to swap what's saved next. */
export async function buildAndOpen(context: Context, open: Open, started: number) {
  if (open.behind) console.log(`Building for ${appNames[open.kind]}`);
  // What's saved from here on isn't in this build for sure.
  open.builtFrom = Date.now();
  await open.gradle?.stop();
  open.gradle = undefined;
  open.swapping = undefined;
  open.texts = new Map(
    sourceFiles(context.project, open.kind).map((file) => [file, readFileSync(file, "utf8")]),
  );
  await (open.kind === "android" ? openAndroid(context, open) : openApple(context, open));
  console.log(
    `Opened on ${appNames[open.kind]} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
}

async function openAndroid(context: Context, open: Open) {
  const { project, choices, post } = context;
  // Without adb, the SDK is still to be set up, which starting an emulator does.
  if ((await androidDevices().catch(() => [])).length === 0) await startEmulator();
  const app = await buildAndroid(project, choices.variant ?? open.android?.variant);
  open.android = app;
  post({ type: "built", into: app.id });
  await launchAndroid(app.id);
  if (app.swaps)
    open.gradle = watchGradle(project, app.variant, (errors) =>
      gradleMade(context, open, app, errors),
    );
}

async function openApple({ project, choices }: Context, open: Open) {
  const folder = join(project.root, ".tscore", "xcode", open.kind);
  const device = open.kind === "ios" ? await simulator() : undefined;
  const built = await buildApple(project, device?.udid, folder, choices.scheme);
  open.files.clear();
  open.patches = 0;
  open.swap = await prepareSwaps(open, built, join(folder, "patches"));
  await device?.booted;
  await launchApple(open, built);
}
