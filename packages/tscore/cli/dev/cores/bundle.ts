// Bundles a save's core with the app's rolldown, and starts it for each app in place of the last one.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Rolldown } from "vite-plus";

import { attach } from "./attach.ts";
import { startCore } from "./core.ts";
import { cores, stage, start, tell } from "./state.ts";

let build = 0;
let bundling: Promise<void> | undefined;
let next: { id: number; started: number } | undefined;

/** Bundles the save, or the latest one once the running bundle is done. */
export function bundle(id: number, started: number) {
  if (bundling) return void (next = { id, started });
  bundling = bundleOnce(started)
    .catch((error: Error & { errors?: Error[] }) =>
      tell({
        type: "failed",
        id,
        message: (error.errors ?? [error]).map((each) => each.message).join("\n"),
      }),
    )
    .finally(() => {
      bundling = undefined;
      const again = next;
      next = undefined;
      if (again) bundle(again.id, again.started);
    });
}

async function bundleOnce(started: number) {
  const number = ++build;
  const file = join(stage, `core-${number}.mjs`);
  await writeBundle(file);
  rmSync(join(stage, `core-${number - 3}.mjs`), { force: true });
  rmSync(join(stage, `core-${number - 3}.mjs.map`), { force: true });
  await startBundle(pathToFileURL(file).href, number, started);
  tell({ type: "bundled" });
}

async function writeBundle(file: string) {
  const { rolldown } = (await import(start.rolldown)) as typeof Rolldown;
  const web = join(start.source, "web.ts");
  const node = join(stage, "node.ts");
  const made = await rolldown({
    input: join(stage, "entry.ts"),
    cwd: start.root,
    platform: "browser",
    resolve: {
      conditionNames: ["scriptc", "browser", "module", "import", "default"],
      alias: {
        "tscore/web": web,
        "tscore/native": join(start.source, "native.ts"),
        tscore: join(stage, "tscore.ts"),
        "@shipmentsh/tscore/web": web,
        "@shipmentsh/tscore/native": join(start.source, "native.ts"),
        "@shipmentsh/tscore": join(stage, "tscore.ts"),
      },
    },
    transform: {
      inject: Object.fromEntries([
        ...start.webNames.map((name) => [name, [web, name]]),
        ...["process", "setImmediate", "clearImmediate", "global"].map((name) => [
          name,
          [node, name],
        ]),
      ]) as Record<string, [string, string]>,
    },
    plugins: [
      {
        name: "tscore",
        resolveId: {
          filter: { id: /^node:/ },
          handler(id, importer) {
            this.error(`${importer ?? "the core"} imports ${id}, and a compiled core has no Node`);
          },
        },
      },
    ],
    onLog(level, message, show) {
      if (message.code === "UNRESOLVED_IMPORT") return show("error", message);
      if (level === "warn" && message.code === "EVAL") return;
      show(level, message);
    },
  });
  await made.write({ format: "esm", file, sourcemap: true, codeSplitting: false });
  await made.close();
}

/** Each app's next core starts before its last one stops. A core that fails to start leaves the running ones alone. */
async function startBundle(bundle: string, number: number, started: number) {
  const current = [...cores.connections].filter((connection) => !connection.outdated);
  const starts = await Promise.allSettled(
    Array.from({ length: Math.max(1, current.length + cores.early.length) }, () =>
      startCore(bundle, number),
    ),
  );
  const fresh = starts.flatMap((start) => (start.status === "fulfilled" ? [start.value] : []));
  const failed = starts.find((start) => start.status === "rejected");
  if (failed) {
    for (const core of fresh) void core.worker.terminate();
    throw failed.reason;
  }
  for (const spare of cores.spares.splice(0)) void spare.worker.terminate();
  cores.spares.push(...fresh);
  cores.good = { bundle, build: number };
  cores.stoppedOnce.clear();
  for (const { app, socket } of cores.early.splice(0)) void attach(app, socket);
  for (const connection of current) {
    cores.reloading.set(connection.app.id, started);
    connection.socket.destroy();
  }
}
