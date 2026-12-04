// One build at a time per project: Xcode, Gradle and tscore dev building at once would otherwise overwrite each other's
// staged files.
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Project } from "./project.ts";

const lockFile = (project: Project) => join(project.root, ".tscore", "lock");

/** Waits for the project's lock and takes it. Returns what lets it go. */
export async function lock(project: Project): Promise<() => void> {
  for (let waited = 0; ; waited += 100) {
    const release = tryLock(project);
    if (release) return release;
    if (waited === 2000) {
      const holder = readHolder(lockFile(project));
      console.error(
        `waiting for another tscore build of ${project.name}${holder ? ` (process ${holder})` : ""} to finish; if none is running, remove ${lockFile(project)}`,
      );
    }
    await sleep(100);
  }
}

/** Takes the project's lock if it's free, or clears it when the build that held it is gone. */
export function tryLock(project: Project): (() => void) | undefined {
  const file = lockFile(project);
  mkdirSync(join(project.root, ".tscore"), { recursive: true });
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return () => rmSync(file, { force: true });
  } catch {}
  const holder = readHolder(file);
  if (holder === undefined) return;
  try {
    if (holder > 0) process.kill(holder, 0);
    else if (Date.now() - statSync(file).mtimeMs > 5000) clearStale(file, holder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") clearStale(file, holder);
  }
}

/** The process in the lock, 0 while its holder is still writing it, or undefined when there's no lock. */
function readHolder(file: string): number | undefined {
  try {
    return Number(readFileSync(file, "utf8")) || 0;
  } catch {
    return undefined;
  }
}

/**
 * Moves the lock aside in one step and removes it only if it's still the one found stale: two builds clearing it at once
 * would otherwise remove the lock the first of them took again.
 */
function clearStale(file: string, holder: number) {
  const aside = `${file}.${process.pid}`;
  try {
    renameSync(file, aside);
  } catch {
    return;
  }
  if (readHolder(aside) !== holder)
    try {
      linkSync(aside, file);
    } catch {}
  rmSync(aside, { force: true });
}
