// tscore dev's apps: builds one with Xcode or Gradle, opens it on the simulator, the Mac or an Android device, and on a
// save of its source swaps what changed, or builds and opens it again.
import type { Project } from "../../build/project.ts";
import { messageOf } from "../../errors.ts";
import type { App } from "../cores/messages.ts";
import { swapAndroid } from "./android/swap.ts";
import { swapApple } from "./apple/swap.ts";
import { buildAndOpen } from "./build.ts";
import {
  appNames,
  opening,
  type AppKind,
  type Apps,
  type Choices,
  type Context,
  type Open,
} from "./open.ts";
import { appsOf, since, watchSource } from "./source.ts";

export function startApps(project: Project, choices: Choices, post: Context["post"]): Apps {
  const opened = new Map<AppKind, Open>();
  const context: Context = { project, choices, post, rebuild };
  const isOpen = (app: App) =>
    [...opened.values()].find((open) =>
      open.kind === "android" ? app.platform === "android" : open.swap?.resources === app.resources,
    );

  function rebuild(open: Open) {
    open.asked = true;
    void work(context, open);
  }

  function rebuildApp(app: App) {
    const open = isOpen(app);
    if (open) rebuild(open);
    return open !== undefined;
  }

  return {
    kinds: appsOf(project),
    open(kind) {
      let open = opened.get(kind);
      if (!open) {
        const fresh = opening(kind);
        opened.set(kind, fresh);
        watchSource(project, fresh, () => void work(context, fresh));
        open = fresh;
      }
      rebuild(open);
    },
    outdated(app, changed) {
      const rebuilding = rebuildApp(app);
      if (rebuilding) console.log(`The core's API changed (${changed.join(", ")})`);
      return rebuilding;
    },
    swapFailed: rebuildApp,
  };
}

/** Swaps or builds the app for what was saved and asked, until nothing is left. */
async function work(context: Context, open: Open) {
  if (open.busy) return;
  open.busy = true;
  while (open.asked || open.saved.size > 0) {
    const started = Math.min(Date.now(), ...open.saved.values());
    const saved = [...open.saved.keys()].filter((path) => since(path, open.builtFrom));
    open.saved.clear();
    if (!open.asked && saved.length === 0) continue;
    try {
      open.behind ||= open.asked;
      open.asked = false;
      const why = open.behind ? "" : await swapSaved(context, open, saved, started);
      if (why === undefined) continue;
      if (why) console.log(`${why}: building for ${appNames[open.kind]} again`);
      await buildAndOpen(context, open, started);
      open.behind = false;
    } catch (error) {
      // The app that's open is still the one built before, so a later save may swap into it.
      console.error(messageOf(error));
    }
  }
  open.busy = false;
}

/** Swaps what the saved files changed, or says why the app has to be built. */
const swapSaved = (context: Context, open: Open, saved: string[], started: number) =>
  open.kind === "android"
    ? swapAndroid(open, saved, started)
    : swapApple(context, open, saved, started);
