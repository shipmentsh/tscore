import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { appSegments } from "../host/paths.ts";
import type { CoreMessage } from "./messages.ts";

/** The core's open databases, in node:sqlite: files under storage, or in memory without it, one per path. */
export class Databases {
  private databases = new Map<number, DatabaseSync>();
  private memory = new Map<string, DatabaseSync>();
  private last = 0;
  private storage: string | undefined;

  constructor(storage: string | undefined) {
    this.storage = storage;
  }

  /** Opens a database, and gives its handle. */
  open(path: string): string {
    this.last += 1;
    this.databases.set(
      this.last,
      this.storage ? new DatabaseSync(made(appFile(this.storage, path))) : this.inMemory(path),
    );
    return String(this.last);
  }

  private inMemory(path: string): DatabaseSync {
    appSegments(path);
    let db = this.memory.get(path);
    if (db === undefined) this.memory.set(path, (db = new DatabaseSync(":memory:")));
    return db;
  }

  /** Runs a sqlite.exec, run, all or close request, and gives its answer. */
  run(message: CoreMessage): string {
    const db = this.databases.get(message.db ?? 0);
    if (!db) throw new Error("The database is closed");
    const params = (message.params ?? []).map((param) =>
      param !== null && typeof param === "object" ? Buffer.from(param.bytes, "base64") : param,
    );
    switch (message.op) {
      case "sqlite.exec":
        db.exec(message.sql ?? "");
        return "null";
      case "sqlite.run": {
        const result = db.prepare(message.sql ?? "").run(...params);
        return JSON.stringify({
          changes: result.changes,
          lastInsertRowid: Number(result.lastInsertRowid),
        });
      }
      case "sqlite.get":
        return JSON.stringify(db.prepare(message.sql ?? "").get(...params) ?? null, wiredBytes);
      case "sqlite.all":
        return JSON.stringify(db.prepare(message.sql ?? "").all(...params), wiredBytes);
      default:
        if (this.storage) db.close();
        this.databases.delete(message.db ?? 0);
        return "null";
    }
  }
}

/** A JSON replacer that writes blobs as { bytes } in base64. */
const wiredBytes = (_: string, value: unknown) =>
  value instanceof Uint8Array ? { bytes: Buffer.from(value).toString("base64") } : value;

/** An app:/ path's file in storage's files folder. */
export function appFile(storage: string, path: string): string {
  return join(storage, "files", ...appSegments(path));
}

/** The file, with its folder made. */
export function made(file: string): string {
  mkdirSync(dirname(file), { recursive: true });
  return file;
}
