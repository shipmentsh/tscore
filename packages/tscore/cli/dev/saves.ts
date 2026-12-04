import { watch } from "node:fs";
import { dirname, isAbsolute, relative } from "node:path";

import { sourcesOf, type Project } from "../build/project.ts";
import { messageOf } from "../errors.ts";

/** Folders a save in never changes the core: tscore's own output, and installed packages. */
export const ignored = /(^|[\\/])(\.tscore|node_modules)([\\/]|$)/;

/** One save's work: check, test, reload. Each gets a fresh project, so it sees the new text, and may go on using it after. */
export type Round = (project: Project, started: number) => Promise<{ after: Promise<void> } | void>;

/** Runs a round at start and after each save, one at a time: saves during one make one more. */
export async function onSaves(
  first: Project,
  load: () => Project,
  round: Round,
  saved: () => void,
): Promise<never> {
  let project = () => first;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const folder = dirname(first.entry);
  const watched = new Set<string>();

  /** Also watches the folders of the core's files outside its own, such as ../shared. */
  function follow(project: Project) {
    for (const file of sourcesOf(project)) {
      const outside = relative(folder, file);
      if (ignored.test(file) || !(outside.startsWith("..") || isAbsolute(outside))) continue;
      const parent = dirname(file);
      if (watched.has(parent)) continue;
      watched.add(parent);
      watch(parent, changed);
    }
  }

  async function next() {
    if (running) return void (again = true);
    running = true;
    do {
      again = false;
      await runRound(project, round, follow);
      project = load;
    } while (again as boolean);
    running = false;
  }

  function settled() {
    saved();
    void next();
  }

  function changed(_: string, file: string | null) {
    if (!file?.endsWith(".ts") || ignored.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(settled, 10);
  }

  await next();
  console.log(`Watching ${relative(process.cwd(), folder) || "."}`);
  watch(folder, { recursive: true }, changed);
  return new Promise(() => {});
}

/** One round, its error shown, and its project let go once the round and what it goes on with are done. */
async function runRound(load: () => Project, round: Round, follow: (project: Project) => void) {
  let project: Project | undefined;
  let after: Promise<void> | undefined;
  try {
    const started = performance.timeOrigin + performance.now();
    project = load();
    follow(project);
    ({ after } = (await round(project, started)) ?? {});
  } catch (error) {
    console.error(messageOf(error));
  }
  if (after) void after.then(() => project?.dispose());
  else project?.dispose();
}
