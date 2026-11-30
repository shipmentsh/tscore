// Storage the web has no standard for: SQLite, secrets and key-value files, answered by the host.
import { ask } from "./host/requests.ts";

export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;
export type RunResult = { changes: number; lastInsertRowid: number };

export class Database {
  private handle: number;

  constructor(handle: number) {
    this.handle = handle;
  }

  /** Runs one or more statements with no parameters, such as a schema. */
  async exec(sql: string): Promise<void> {
    await ask(JSON.stringify({ op: "sqlite.exec", db: this.handle, sql }));
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    return JSON.parse(
      await ask(JSON.stringify({ op: "sqlite.run", db: this.handle, sql, params })),
    ) as RunResult;
  }

  async all(sql: string, params: SqlValue[] = []): Promise<Row[]> {
    return JSON.parse(
      await ask(JSON.stringify({ op: "sqlite.all", db: this.handle, sql, params })),
    ) as Row[];
  }

  async get(sql: string, params: SqlValue[] = []): Promise<Row | null> {
    return (await this.all(sql, params))[0] ?? null;
  }

  async close(): Promise<void> {
    await ask(JSON.stringify({ op: "sqlite.close", db: this.handle }));
  }
}

export const sqlite = {
  /** Opens or creates a database. `app:/data/app.db` is in the app's own storage; the grant `sqlite.open <path>` allows it. */
  async open(path: string): Promise<Database> {
    return new Database(Number(await ask(JSON.stringify({ op: "sqlite.open", path }))));
  },
};

/** Named string values kept by the host under one kind of op: get, set and delete. */
function store(kind: string) {
  return {
    async get(name: string): Promise<string | null> {
      return JSON.parse(await ask(JSON.stringify({ op: `${kind}.get`, name }))) as string | null;
    },
    async set(name: string, value: string): Promise<void> {
      await ask(JSON.stringify({ op: `${kind}.set`, name, value }));
    },
    async delete(name: string): Promise<void> {
      await ask(JSON.stringify({ op: `${kind}.delete`, name }));
    },
  };
}

/** Secrets kept in the Keychain on Apple platforms and under a Keystore key on Android. Each name needs the grant `secret.keep <name>`. */
export const secrets = store("secret");

/** Small values kept as files in the app's own storage. */
export const kv = store("kv");
