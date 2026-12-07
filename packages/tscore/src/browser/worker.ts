// The owner tab's worker: SQLite on OPFS (the opfs-sahpool VFS, so no COOP/COEP headers) and the app's files in OPFS.
// Where a browser refuses OPFS, as some private windows do, both stay in memory until the owner tab closes.
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";

type SqliteJob =
  | { op: "sqlite.exec"; path: string; sql: string }
  | {
      op: "sqlite.run" | "sqlite.get" | "sqlite.all";
      path: string;
      sql: string;
      params: unknown[];
    };
type FileJob =
  | { op: "file.read" | "file.list" | "file.delete"; path: string[] }
  | { op: "file.write"; path: string[]; data: Uint8Array<ArrayBuffer> };
export type Job = SqliteJob | FileJob;

// In the WebWorker library, which the package's DOM types leave out.
type SyncAccess = {
  truncate(size: number): void;
  write(data: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
};

export type Done =
  | { id: string; ok: true; value: unknown }
  | { id: string; ok: false; message: string };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ id: string; job: Job }>) => void;
  postMessage(message: Done): void;
};

let ready: Promise<(path: string) => Database> | null = null;
const databases = new Map<string, Database>();
const memoryFiles = new Map<string, Uint8Array>();
let root: Promise<FileSystemDirectoryHandle | null> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let autocommit: ((db: Database) => boolean) | null = null;

function opener(): Promise<(path: string) => Database> {
  ready ??= (async () => {
    const sqlite3 = await sqlite3InitModule();
    autocommit = (db) => sqlite3.capi.sqlite3_get_autocommit(db.pointer!) !== 0;
    // A tab that just took over waits for the last owner's worker to let go of the files.
    for (let wait = 100; ; wait *= 2) {
      try {
        const pool = await sqlite3.installOpfsSAHPoolVfs({ name: "tscore" });
        return (path: string) => new pool.OpfsSAHPoolDb(path);
      } catch (error) {
        if (wait < 1600) {
          await new Promise((resolve) => setTimeout(resolve, wait));
          continue;
        }
        console.warn(
          "tscore: OPFS isn't available here, so SQLite keeps databases in memory",
          error,
        );
        return () => new sqlite3.oo1.DB(":memory:");
      }
    }
  })().catch((error: unknown) => {
    ready = null;
    throw error;
  });
  return ready;
}

async function database(path: string): Promise<Database> {
  let db = databases.get(path);
  if (db === undefined) databases.set(path, (db = (await opener())(path)));
  return db;
}

function bound(params: unknown[]) {
  return params.length > 0 ? (params as (string | number | null | Uint8Array)[]) : undefined;
}

async function sqlite(job: SqliteJob): Promise<unknown> {
  const db = await database(job.path);
  if (job.op === "sqlite.exec") {
    db.exec(job.sql);
    return null;
  }
  if (job.op === "sqlite.run") {
    db.exec({ sql: job.sql, bind: bound(job.params) });
    return {
      changes: db.changes(),
      lastInsertRowid: Number(db.selectValue("select last_insert_rowid()")),
    };
  }
  if (job.op === "sqlite.get") {
    const stmt = db.prepare(job.sql);
    try {
      const params = bound(job.params);
      if (params !== undefined) stmt.bind(params);
      return stmt.step() ? stmt.get({}) : null;
    } finally {
      stmt.finalize();
    }
  }
  return db.exec({
    sql: job.sql,
    bind: bound(job.params),
    rowMode: "object",
    returnValue: "resultRows",
  });
}

function filesRoot(): Promise<FileSystemDirectoryHandle | null> {
  root ??= navigator.storage
    .getDirectory()
    .then((opfs) => opfs.getDirectoryHandle("files", { create: true }))
    .catch((error: unknown) => {
      console.warn("tscore: OPFS isn't available here, so files stay in memory", error);
      return null;
    });
  return root;
}

/** The folder holding the path's last segment, or null when it's missing and create is false. */
async function folder(
  top: FileSystemDirectoryHandle,
  parts: string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  let at = top;
  for (const part of parts) {
    try {
      at = await at.getDirectoryHandle(part, { create });
    } catch (error) {
      if (!create && error instanceof DOMException) return null;
      throw error;
    }
  }
  return at;
}

async function files(job: FileJob): Promise<unknown> {
  const top = await filesRoot();
  if (top === null) return filesInMemory(job);
  const name = job.path.at(-1)!;
  const parent = await folder(top, job.path.slice(0, -1), job.op === "file.write");
  if (job.op === "file.write") {
    const handle = await parent!.getFileHandle(name, { create: true });
    // Written to a copy that replaces the file when it closes, so a tab that dies mid-write leaves the old file.
    // Safari before 26 has no createWritable, and writes in place.
    if ("createWritable" in handle) {
      const writable = await handle.createWritable();
      try {
        await writable.write(job.data);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      return null;
    }
    const access = await (
      handle as unknown as { createSyncAccessHandle(): Promise<SyncAccess> }
    ).createSyncAccessHandle();
    try {
      access.truncate(0);
      access.write(job.data, { at: 0 });
      access.flush();
    } finally {
      access.close();
    }
    return null;
  }
  if (parent === null) return job.op === "file.list" ? [] : null;
  if (job.op === "file.read") {
    try {
      const file = await (await parent.getFileHandle(name)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }
  if (job.op === "file.list") {
    const inside = await folder(parent, [name], false);
    if (inside === null) return [];
    const names: string[] = [];
    for await (const entry of inside.keys()) names.push(entry);
    return names.sort();
  }
  await parent.removeEntry(name, { recursive: true }).catch(() => undefined);
  return null;
}

function filesInMemory(job: FileJob): unknown {
  const path = job.path.join("/");
  const under = (key: string) => key.startsWith(`${path}/`);
  if (job.op === "file.write") memoryFiles.set(path, job.data);
  else if (job.op === "file.read") return memoryFiles.get(path) ?? null;
  else if (job.op === "file.list")
    return [
      ...new Set(
        [...memoryFiles.keys()]
          .filter(under)
          .map((key) => key.slice(path.length + 1).split("/")[0]!),
      ),
    ].sort();
  else
    for (const key of memoryFiles.keys()) if (key === path || under(key)) memoryFiles.delete(key);
  return null;
}

async function work(job: Job): Promise<unknown> {
  return typeof job.path === "string"
    ? await sqlite(job as SqliteJob)
    : await files(job as FileJob);
}

type Message = { id: string; job: Job };

// A transaction holds its database for the tab that began it: other tabs' statements wait until it ends,
// and if that tab closes first, the transaction is rolled back.
const held = new Map<string, string>();
const watched = new Set<string>();
let waiting: Message[] = [];

// One job at a time, so a file is never open twice and statements run in the order the tabs sent them.
scope.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data)).catch(() => {});
};

async function handle(message: Message): Promise<void> {
  const { id, job } = message;
  const tab = id.slice(0, id.lastIndexOf(":"));
  const path = typeof job.path === "string" ? job.path : null;
  const holder = path === null ? undefined : held.get(path);
  if (holder !== undefined && holder !== tab) {
    waiting.push(message);
    return;
  }
  try {
    scope.postMessage({ id, ok: true, value: await work(job) });
  } catch (error) {
    scope.postMessage({
      id,
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (path !== null) await settle(path, tab);
}

async function settle(path: string, tab: string): Promise<void> {
  const db = databases.get(path);
  if (db === undefined || autocommit === null) return;
  if (!autocommit(db)) {
    if (!held.has(path)) watch(path, tab);
    return;
  }
  if (held.delete(path)) await release();
}

function watch(path: string, tab: string): void {
  held.set(path, tab);
  if (watched.has(tab)) return;
  watched.add(tab);
  // Each tab holds this lock while it's open, so the worker gets it once the tab is gone.
  void navigator.locks?.request(`tscore-tab-${tab}`, () => {
    queue = queue.then(() => abandon(tab)).catch(() => {});
  });
}

async function abandon(tab: string): Promise<void> {
  watched.delete(tab);
  const left = [...held].filter(([, holder]) => holder === tab);
  for (const [path] of left) {
    try {
      databases.get(path)?.exec("ROLLBACK");
    } catch {
      // Already rolled back or closed.
    }
    held.delete(path);
  }
  if (left.length > 0) await release();
}

/** Runs the jobs that waited, in order; those whose database another transaction now holds wait again. */
async function release(): Promise<void> {
  const again = waiting;
  waiting = [];
  for (const message of again) await handle(message).catch(() => {});
}
