import { buildAhead } from "../build/ahead.ts";
import { apiOf } from "../build/api-digest.ts";
import { check } from "../build/check.ts";
import { buildCore } from "../build/core.ts";
import { linkAndroidReload } from "../build/link/android.ts";
import { linkReload } from "../build/link/apple.ts";
import type { Project } from "../build/project.ts";
import { reloadAndroid } from "../control/android.ts";
import { messageOf } from "../errors.ts";
import type { Surface } from "../surface/types.ts";
import type { Round } from "./saves.ts";
import { runTests } from "./tests.ts";

export const reloadTargets = ["ios-simulator", "macos", "android"] as const;
export type ReloadTarget = (typeof reloadTargets)[number];

/** A save with --native: the compiled core reloads, unless its API changed. */
export function nativeRound(target: ReloadTarget): Round {
  let last: string | undefined;
  return async (project) => {
    last = await checkAndReload(project, target, last);
  };
}

/** The check, the tests, then the reload unless the API changed. Returns the API it saw. */
async function checkAndReload(
  project: Project,
  target: ReloadTarget,
  last: string | undefined,
): Promise<string> {
  const started = performance.now();
  const ahead = buildAhead(project, target);
  let surface: Surface;
  try {
    surface = check(project);
  } catch (error) {
    await ahead?.stop();
    throw error;
  }
  console.log(`Checked in ${Math.round(performance.now() - started)} ms`);
  const api = apiOf(surface);
  if (last !== undefined && api !== last) {
    console.log(
      "The core's API changed: build the app again to use it. Saves reload again once it's running.",
    );
    await ahead?.stop();
    await runTests(project, surface);
    return api;
  }
  // The tests run beside the build, so a reload waits only for scriptc.
  const reloaded = (async () => {
    const archive =
      (await ahead?.take(project, surface)) ??
      (await buildCore(project, surface, [target], true))[0]!;
    if (!(await reload(project, surface, archive, target)))
      return console.log(
        "The running app was built against another API: build it again to reload into it.",
      );
    console.log(`Reloaded in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  })().catch(async (error) => {
    await ahead?.stop();
    console.error(messageOf(error));
  });
  await Promise.all([runTests(project, surface), reloaded]);
  return api;
}

/** Loads the archive into the running app. Returns whether the app took it. */
async function reload(project: Project, surface: Surface, archive: string, target: ReloadTarget) {
  if (target !== "android") {
    await linkReload(project, surface, archive, target);
    return true;
  }
  return reloadAndroid(project, await linkAndroidReload(project, archive), apiOf(surface));
}
