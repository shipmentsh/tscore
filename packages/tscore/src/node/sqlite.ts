import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { CoreMessage } from "./messages.ts";

/** The core's open databases, in node:sqlite: files under storage, or in memory without it. */
export class Databases {
  private databases = new Map<number, DatabaseSync>();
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
      new DatabaseSync(this.storage ? appFile(this.storage, path) : ":memory:"),
    );
    return String(this.last);
  }

  /** Runs a sqlite.exec, run, all or close request, and gives its answer. */
  run(message: CoreMessage): string {
    const db = this.databases.get(message.db ?? 0);
    if (!db) throw new Error("The database is closed");
    const params = message.params ?? [];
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
      case "sqlite.all":
        return JSON.stringify(db.prepare(message.sql ?? "").all(...params));
      default:
        db.close();
        this.databases.delete(message.db ?? 0);
        return "null";
    }
  }
}

/** An app:/ path's file under storage, with its folder made. */
function appFile(storage: string, path: string): string {
  if (!path.startsWith("app:/") || path.split("/").includes(".."))
    throw new Error(`${path} must start with app:/ and stay in the app's storage`);
  const file = join(storage, path.slice(5));
  mkdirSync(dirname(file), { recursive: true });
  return file;
}
