// Swapping a running Android app's Kotlin: its Gradle sees each save, and says what it made of them.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { Context, Open } from "../open.ts";
import type { AndroidApp } from "./gradle.ts";

/** Leaves the saved files to Gradle, or says why the app has to be built. */
export function swapAndroid(open: Open, saved: string[], started: number): string | undefined {
  const changed = saved.filter((path) => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (text === open.texts.get(path)) return false;
    if (text !== undefined) open.texts.set(path, text);
    return true;
  });
  if (changed.length === 0) return;
  const other = changed.find(
    (path) => !open.android?.swaps || !path.endsWith(".kt") || !existsSync(path),
  );
  if (other) return `${basename(other)} changed`;
  open.swapping ??= started;
}

/** What Gradle made of the saves since it last did. */
export function gradleMade(
  { project, post, rebuild }: Context,
  open: Open,
  { id, variant }: AndroidApp,
  errors: string,
) {
  const started = open.swapping ?? Date.now();
  open.swapping = undefined;
  if (errors) return console.error(errors);
  const made = JSON.parse(
    readFileSync(join(project.root, ".tscore", "android", variant, "swap.json"), "utf8"),
  ) as { same?: true; why?: string; dex: string; classes: unknown[]; reset: number[] };
  if (made.same) return;
  if (made.why) {
    console.log(made.why);
    return rebuild(open);
  }
  const { dex: data, classes, reset } = made;
  const line = JSON.stringify({ op: "swap", data, classes, reset });
  post({ type: "swap", into: id, line, all: true, started });
}
