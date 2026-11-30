import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { Worker } from "node:worker_threads";

import type { Project } from "../build/project.ts";
import { webNames } from "../build/stage/web-names.ts";
import { fail } from "../errors.ts";
import { sourceDir } from "../files.ts";
import { reachAndroid } from "./apps/android/device.ts";
import { startApps } from "./apps/index.ts";
import type { Apps, Choices } from "./apps/open.ts";
import type { CoresStart, FromCores, ToCores } from "./cores/messages.ts";
import { devPort, reloadFolder, runningDev } from "./reach.ts";
import { rolldownOf } from "./vite-plus.ts";

export type Cores = {
  apps: Apps;
  /** Bundles the core and starts it in the running apps. */
  bundle(started?: number): void;
  /** Bundles a save before its check. */
  saved(): void;
  post(message: ToCores): void;
  /** Shows a bundle's failure once the check of the same save found nothing: the check's own words are better. */
  checked(ok: boolean): void;
};

/** Starts the thread that runs the core for each app, and says where it is in .tscore/reload/dev. */
export function startCores(
  project: Project,
  { inspect = false, ...choices }: Choices & { inspect?: boolean | undefined },
): Cores {
  const other = runningDev(project);
  if (other) fail(`tscore dev is already running here, as process ${other.pid}`, "dev");
  const worker = startThread(project, inspect);
  const marker = join(reloadFolder(project), "dev");
  /** The cores' own, which would outlive this one while a debugger holds them. */
  const processes = new Set<number>();
  let last = 0;
  /** Whether the last save's check passed, once it's done. */
  let ok: boolean | undefined;
  let failure: string | undefined;
  const show = () => {
    if (ok && failure !== undefined) console.error(failure);
    if (ok !== undefined) failure = undefined;
  };
  mkdirSync(dirname(marker), { recursive: true });
  worker.on("message", heard);
  stopWithThis(marker, processes);
  const post = (message: ToCores) => worker.postMessage(message);
  const apps = startApps(project, choices, post);

  function heard(message: FromCores) {
    if (message.type === "listening") {
      writeFileSync(marker, `${message.port} ${process.pid}\n`);
      if (apps.kinds.includes("android")) reachAndroid(project.name, message.port);
    } else if (message.type === "outdated") {
      if (apps.outdated(message.app, message.changed)) return;
      const name = message.app.device || message.app.platform;
      console.log(
        `The core's API changed (${message.changed.join(", ")}): build ${name}'s app again to use it.`,
      );
    } else if (message.type === "process")
      processes[message.running ? "add" : "delete"](message.pid);
    else if (message.type === "swapFailed") apps.swapFailed(message.app);
    else if (message.type === "failed" && message.id === last) {
      failure = message.message;
      show();
    }
  }

  function bundle(started = performance.timeOrigin + performance.now()) {
    failure = undefined;
    post({ type: "bundle", id: ++last, started });
  }

  return {
    apps,
    post,
    bundle,
    saved() {
      ok = undefined;
      bundle();
    },
    checked(passed) {
      ok = passed;
      // After what the thread sent while the check held this one.
      setImmediate(show);
    },
  };
}

function startThread(project: Project, inspect: boolean): Worker {
  const file = join(import.meta.dirname, "cores", `index${extname(import.meta.filename)}`);
  const workerData: CoresStart = {
    root: project.root,
    port: devPort(project.name),
    source: sourceDir,
    rolldown: rolldownOf(project),
    webNames: [...webNames],
    inspect,
  };
  return new Worker(file, { workerData }).on("error", stopped);
}

function stopped(error: Error) {
  console.error(error);
  process.exit(1);
}

/** Empties the marker and ends the cores' processes when this one ends, as it does on a signal. */
function stopWithThis(marker: string, processes: Set<number>) {
  // Left empty rather than removed: builds read it to know whether a stand-in will do.
  function exited() {
    writeFileSync(marker, "");
    for (const pid of processes)
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
  }
  process.on("exit", exited);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => process.exit(0));
}
