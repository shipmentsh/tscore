// Storage the web has no standard for on every platform: SQLite, key-value, secrets and files, answered by the host.
import { fromBase64, toBase64, unwired, wired } from "./bytes.ts";
import { databaseChanged, listen, unlisten, writes } from "./host/changes.ts";
import { ask } from "./host/requests.ts";

export type SqlValue = string | number | null | Uint8Array;
export type Row = Record<string, SqlValue>;
export type RunResult = { changes: number; lastInsertRowid: number };
type WiredRow = Record<string, unknown>;

export class Database {
  private handle: number;
  private path: string;
  private listeners = new Set<() => void>();

  constructor(handle: number, path: string) {
    this.handle = handle;
    this.path = path;
  }

  /** Runs one or more statements with no parameters, such as a schema. */
  async exec(sql: string): Promise<void> {
    await ask(JSON.stringify({ op: "sqlite.exec", db: this.handle, sql }));
    this.wrote(sql);
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    return JSON.parse(await this.query("sqlite.run", sql, params)) as RunResult;
  }

  async all(sql: string, params: SqlValue[] = []): Promise<Row[]> {
    const rows = JSON.parse(await this.query("sqlite.all", sql, params)) as WiredRow[];
    return rows.map(unwiredRow);
  }

  async get(sql: string, params: SqlValue[] = []): Promise<Row | null> {
    const row = JSON.parse(await this.query("sqlite.get", sql, params)) as WiredRow | null;
    return row === null ? null : unwiredRow(row);
  }

  /** Calls `listener` after writes to this database, once per turn: this core's, and on the web other tabs'. Returns a function that stops it. */
  onChange(listener: () => void): () => void {
    const call = () => listener();
    this.listeners.add(call);
    listen(this.path, call);
    return () => {
      this.listeners.delete(call);
      unlisten(this.path, call);
    };
  }

  async close(): Promise<void> {
    for (const listener of this.listeners) unlisten(this.path, listener);
    this.listeners.clear();
    await ask(JSON.stringify({ op: "sqlite.close", db: this.handle }));
  }

  private async query(op: string, sql: string, params: SqlValue[]): Promise<string> {
    const json = await ask(JSON.stringify({ op, db: this.handle, sql, params: params.map(wired) }));
    this.wrote(sql);
    return json;
  }

  private wrote(sql: string): void {
    if (writes(sql)) databaseChanged(this.path);
  }
}

function unwiredRow(row: WiredRow): Row {
  const out: Row = {};
  for (const [column, value] of Object.entries(row)) out[column] = unwired(value) as SqlValue;
  return out;
}

export const sqlite = {
  /** Opens or creates a database. `app:/data/app.db` is in the app's own storage; the grant `sqlite.open <path>` allows it. */
  async open(path: string): Promise<Database> {
    return new Database(Number(await ask(JSON.stringify({ op: "sqlite.open", path }))), path);
  },
};

async function one(op: string, name: string, value?: string): Promise<string | null> {
  return JSON.parse(await ask(JSON.stringify({ op, name, value }))) as string | null;
}

/** Secrets kept in the Keychain on Apple platforms and under a Keystore key on Android. Each name needs the grant `secret.keep <name>`. */
export const secrets = {
  get: (name: string): Promise<string | null> => one("secret.get", name),
  async set(name: string, value: string): Promise<void> {
    await one("secret.set", name, value);
  },
  async delete(name: string): Promise<void> {
    await one("secret.delete", name);
  },
};

/** Small values in the app's own storage, with AsyncStorage's and localStorage's names. */
export const kv = {
  getItem: (key: string): Promise<string | null> => one("kv.get", key),
  async setItem(key: string, value: string): Promise<void> {
    await one("kv.set", key, value);
  },
  async removeItem(key: string): Promise<void> {
    await one("kv.delete", key);
  },
  async getMany(keys: string[]): Promise<Record<string, string | null>> {
    const values = await Promise.all(keys.map((key) => one("kv.get", key)));
    const out: Record<string, string | null> = {};
    keys.forEach((key, index) => (out[key] = values[index] ?? null));
    return out;
  },
  async setMany(entries: Record<string, string>): Promise<void> {
    await Promise.all(Object.entries(entries).map(([key, value]) => one("kv.set", key, value)));
  },
  async removeMany(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => one("kv.delete", key)));
  },
  async getAllKeys(): Promise<string[]> {
    return JSON.parse(await ask(JSON.stringify({ op: "kv.keys" }))) as string[];
  },
  async clear(): Promise<void> {
    await kv.removeMany(await kv.getAllKeys());
  },
};

/** Files in the app's own storage, at app:/ paths. A folder needs the grant `files.keep <folder>`. */
export const files = {
  async read(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const data = JSON.parse(await ask(JSON.stringify({ op: "file.read", path }))) as string | null;
    return data === null ? null : fromBase64(data);
  },
  async readText(path: string): Promise<string | null> {
    const bytes = await files.read(path);
    return bytes === null ? null : new TextDecoder().decode(bytes);
  },
  async write(path: string, data: Uint8Array | string): Promise<void> {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    await ask(JSON.stringify({ op: "file.write", path, data: toBase64(bytes) }));
  },
  /** The names in a folder, files and folders alike, sorted; none when it's missing. */
  async list(path: string): Promise<string[]> {
    return JSON.parse(await ask(JSON.stringify({ op: "file.list", path }))) as string[];
  },
  /** Deletes a file, or a folder and what's in it. A missing one is fine. */
  async delete(path: string): Promise<void> {
    await ask(JSON.stringify({ op: "file.delete", path }));
  },
};
