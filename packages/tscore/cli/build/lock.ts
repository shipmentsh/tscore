// One build at a time per project: Xcode, Gradle and tscore dev building at once would otherwise overwrite each other's
// staged files.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Project } from "./project.ts";

/** Waits for the project's lock and takes it. Returns what lets it go. */
export async function lock(project: Project): Promise<() => void> {
  for (let waited = 0; ; waited += 100) {
    const release = tryLock(project);
    if (release) return release;
    if (waited === 2000)
      console.error(`waiting for another tscore build of ${project.name} to finish`);
    await sleep(100);
  }
}

/** Takes the project's lock if it's free, or clears it when the build that held it is gone. */
export function tryLock(project: Project): (() => void) | undefined {
  mkdirSync(join(project.root, ".tscore"), { recursive: true });
  const file = join(project.root, ".tscore", "lock");
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return () => rmSync(file, { force: true });
  } catch {}
  try {
    const holder = Number(readFileSync(file, "utf8"));
    if (holder > 0) process.kill(holder, 0);
    else if (Date.now() - statSync(file).mtimeMs > 5000) rmSync(file, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(file, { force: true });
  }
}
