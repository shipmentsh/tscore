import { readFileSync } from "node:fs";

import type { Surface } from "../surface/types.ts";
import { compileIn, shown } from "./core.ts";
import { tryLock } from "./lock.ts";
import type { Project } from "./project.ts";
import { keepStage, lastStage, sameStage, stageOf, writeStage, type Stage } from "./stage/index.ts";
import type { Target } from "./targets.ts";

/** A dev build of a save, started before its check. */
type Ahead = {
  /** The archive, when the check staged what the build did; otherwise the build is stopped, and nothing comes. */
  take(project: Project, surface: Surface): Promise<string | null>;
  stop(): Promise<void>;
};

/**
 * Starts a save's dev build at once: the last stage, with each saved file's new text and the imports its old text took.
 * The check takes a tenth of a second, and nearly always stages the same. Nothing starts without a stage to begin from, or
 * when the save may change what's staged around it.
 */
export function buildAhead(project: Project, target: Target): Ahead | undefined {
  const ahead = savedStage();
  if (!ahead) return;
  const release = tryLock(project);
  if (!release) return;
  const stopped = new AbortController();
  const built = (async () => {
    try {
      writeStage(ahead);
      return await compileIn(project, ahead.dir, [target], true, stopped.signal);
    } finally {
      release();
    }
  })();
  built.catch(() => {});
  const stop = async () => {
    stopped.abort();
    await built.catch(() => {});
  };
  return {
    stop,
    async take(checked, surface) {
      const stage = stageOf(checked, surface, true);
      if (!sameStage(stage, ahead)) {
        await stop();
        return null;
      }
      keepStage(stage);
      return shown(await built)[0]!;
    },
  };
}

/** The last stage with the saved files' text, or nothing when a save changed what more than a file's text stages. */
function savedStage(): Stage | undefined {
  const last = lastStage();
  if (last === undefined) return;
  const ahead = { ...last, files: new Map(last.files) };
  try {
    for (const [path, source] of ahead.sources) {
      // The check's text has no byte order mark.
      const text = readFileSync(source.file, "utf8").replace(/^﻿/, "");
      if (text === source.text) continue;
      if (source.suffix === undefined) return;
      ahead.files.set(path, text + source.suffix);
    }
  } catch {
    return;
  }
  return ahead;
}
