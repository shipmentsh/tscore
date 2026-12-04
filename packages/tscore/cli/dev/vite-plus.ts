// The app's own Vite+ pieces: tscore has no copy of its own, so an app's packages share one tscore.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Project } from "../build/project.ts";
import { fail } from "../errors.ts";

/** The app's own rolldown, as a URL: Vite's, or the one its Vite+ brings. */
export function rolldownOf(project: Project): string {
  const app = createRequire(join(project.root, "package.json"));
  for (const resolve of [
    () => app.resolve("vite/rolldown"),
    () => createRequire(realpathSync(app.resolve("vite-plus"))).resolve("vite/rolldown"),
  ])
    try {
      return pathToFileURL(resolve()).href;
    } catch {}
  return fail(
    "tscore dev bundles the core with Vite+: add vite-plus to the app's devDependencies",
    "setup",
  );
}

/** The app's own Vitest, from its Vite+. */
export async function vitest(project: Project): Promise<typeof import("vite-plus/test/node")> {
  let path: string;
  try {
    path = createRequire(join(project.root, "package.json")).resolve("vite-plus/test/node");
  } catch {
    return fail(
      "tscore dev runs the core's tests and tscore dev --core in Vite+: add vite-plus to the app's devDependencies",
      "setup",
    );
  }
  return await import(pathToFileURL(path).href);
}
