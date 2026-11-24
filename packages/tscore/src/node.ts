// A host in Node, for tscore dev --core and the core's tests: it answers the core's requests with Node's own fetch,
// WebSocket, timers and node:sqlite, and keeps secrets and key-value files in a folder.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { receive } from "./host.ts";

type Request = {
  op: string;
  id?: number;
  name?: string;
  value?: string;
  error?: { name: string; message: string; code: string; stack: string };
  ms?: number;
  target?: number;
  url?: string;
  method?: string;
  headers?: [string, string][];
  body?: string | null;
  protocols?: string[];
  socket?: number;
  data?: string;
  code?: number;
  reason?: string;
  path?: string;
  db?: number;
  sql?: string;
  params?: (string | number | null)[];
  level?: string;
  message?: string;
  args?: string;
  stream?: boolean;
};

export type { Request as CoreMessage };

export type NodeHostOptions = {
  /** The grants the core exports. Without them, every request is allowed. */
  grants?: string[];
  /** Where app:/ paths, secrets and key-value files live. Without it, SQLite is in memory and the rest too. */
  storage?: string;
  /** Each reply, failure, state and event the core sends, and each line it logs. */
  onMessage?: (message: Request) => void;
  /** The core's receive, when the core was loaded apart from this module, as tscore dev --core loads its staged entry. */
  receive?: (json: string) => void;
  /** Answers native interface calls, by "interface.method". Unanswered calls wait in waiting(). */
  natives?: Map<string, NativeAnswer>;
  /** Fetches answered by URL prefix, the longest first; any other fetch goes to the network. */
  fetches?: Map<string, FetchStub>;
};

export type NativeAnswer = (...args: unknown[]) => unknown;
export type FetchStub =
  | { status?: number; json?: unknown; body?: string; headers?: Record<string, string> }
  | { fail: string; message?: string };

/** A native call no answer was set up for, waiting for the test. */
export type WaitingNative = {
  name: string;
  args: unknown[];
  answer(value?: unknown): void;
  fail(code: string, message?: string): void;
  push(value: unknown): void;
  end(): void;
};

/** Node's WebSocket, which takes headers as well as protocols, though the DOM's type says only protocols. */
const NodeWebSocket = WebSocket as unknown as new (
  url: string,
  options: { protocols: string[]; headers: [string, string][] },
) => WebSocket;

declare global {
  var send: (message: string) => void;
}

/** Installs the host as the core's send. Calls go in with call(). */
export function startNodeHost(options: NodeHostOptions = {}): NodeHost {
  const host = new NodeHost(options);
  globalThis.send = (message) => host.handle(JSON.parse(message) as Request);
  return host;
}

export class NodeHost {
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private sockets = new Map<number, WebSocket>();
  private databases = new Map<number, DatabaseSync>();
  private lastDatabase = 0;
  private memory = new Map<string, string>();
  private calls = new Map<
    number,
    { resolve: (value: string) => void; reject: (error: Error) => void }
  >();
  private lastCall = 1000000;
  private lastModel = 0;
  /** Native calls with no answer set up, oldest first. */
  readonly waiting: WaitingNative[] = [];
  /** Fetches made, by URL. */
  readonly fetched: string[] = [];
  /** Failures nobody arranged: requests the host refused, and errors the core logged. */
  readonly failures: string[] = [];
  /** Requests still being answered, such as a fetch to the network. */
  inFlight = 0;
  /** Every state and event the core sent, oldest first. */
  readonly values: Request[] = [];

  private options: NodeHostOptions;
  private receive: (json: string) => void;

  constructor(options: NodeHostOptions) {
    this.options = options;
    this.receive = options.receive ?? receive;
  }

  /** Calls an exported function with its arguments, as the Swift or Kotlin API would. */
  call(name: string, args: unknown[] = []): Promise<string> {
    return this.request({ call: name, args: JSON.stringify(args) });
  }

  /** Tells the core what the device says: whether the app is active, and whether there's a network. */
  system(news: { active?: boolean; online?: boolean }): void {
    this.receive(JSON.stringify({ id: -1, ...news }));
  }

  /** Sets an input, exported or in a screen model, as the Swift or Kotlin API would. */
  setInput(name: string, value: unknown, model = 0, seq = 1): void {
    this.receive(JSON.stringify({ id: -1, input: name, model, value: JSON.stringify(value), seq }));
  }

  /** Opens a screen model, as a screen appearing does, and gives its id. */
  open(name: string, args: unknown[] = []): number {
    this.lastModel += 1;
    this.receive(
      JSON.stringify({ id: -1, open: name, model: this.lastModel, args: JSON.stringify(args) }),
    );
    return this.lastModel;
  }

  /** Calls a screen model's action, as the Swift or Kotlin API would. */
  callModel(model: number, name: string, args: unknown[] = []): Promise<string> {
    return this.request({ call: name, model, args: JSON.stringify(args) });
  }

  /** Releases a screen model, as a closing screen does. */
  release(model: number): void {
    this.receive(JSON.stringify({ id: -1, release: model }));
  }

  private request(message: object): Promise<string> {
    this.lastCall += 1;
    const id = this.lastCall;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.receive(JSON.stringify({ id, ...message }));
    });
  }

  handle(message: Request): void {
    const id = message.id ?? 0;
    switch (message.op) {
      case "reply":
      case "fail":
        return this.settle(message);
      case "state":
      case "event":
        this.values.push(message);
        return this.options.onMessage?.(message);
      case "log":
        if (message.level === "error") this.failures.push(message.message ?? "");
        if (this.options.onMessage) return this.options.onMessage(message);
        return console.log(`[${message.level}] ${message.message}`);
      case "timer":
        this.timers.set(
          id,
          setTimeout(() => this.timers.delete(id) && this.answer(id, true, ""), message.ms ?? 0),
        );
        return;
      case "cancel":
        clearTimeout(this.timers.get(message.target ?? 0));
        this.timers.delete(message.target ?? 0);
        return;
      case "fetch":
        void this.fetch(id, message);
        return;
      case "websocket.open":
        return this.openSocket(id, message);
      case "websocket.send":
        this.sockets.get(message.socket ?? 0)?.send(message.data ?? "");
        return;
      case "websocket.close":
        this.sockets.get(message.socket ?? 0)?.close(message.code ?? 1000, message.reason ?? "");
        return;
      case "sqlite.open":
      case "sqlite.exec":
      case "sqlite.run":
      case "sqlite.all":
      case "sqlite.close":
        return this.sqlite(id, message);
      case "secret.get":
      case "secret.set":
      case "secret.delete":
        if (!this.allows("secret.keep", message.name ?? ""))
          return this.refuse(id, "refused", missing("secret.keep", message.name ?? ""));
        return this.stored(id, "secrets", message);
      case "kv.get":
      case "kv.set":
      case "kv.delete":
        return this.stored(id, "kv", message);
      case "native":
        return this.native(id, message);
      case "native.stop":
        return this.answer(message.target ?? 0, true, "", false);
      default:
        return this.refuse(id, "invalid", `The host has no handler for ${message.op}`);
    }
  }

  private settle(message: Request): void {
    const call = this.calls.get(message.id ?? 0);
    if (!call) return this.options.onMessage?.(message);
    this.calls.delete(message.id ?? 0);
    this.options.onMessage?.(message);
    if (message.op === "reply") return call.resolve(message.value ?? "null");
    const failure = message.error ?? {
      name: "Error",
      message: "the core failed",
      code: "error",
      stack: "",
    };
    call.reject(Object.assign(new Error(failure.message), failure));
  }

  /** On a later turn, as a native host's inbox would. */
  private answer(id: number, ok: boolean, value: string, more = false): void {
    const message = JSON.stringify(more ? { id, ok, value, more } : { id, ok, value });
    setTimeout(() => this.receive(message), 0);
  }

  private refuse(id: number, code: string, message: string): void {
    this.failures.push(`${code}: ${message}`);
    this.answer(id, false, JSON.stringify({ code, message }));
  }

  /** A native interface call: answered by the test's answer for it, or left waiting for the test. */
  private native(id: number, message: Request): void {
    const name = `${message.name}.${message.method}`;
    const args = JSON.parse(message.args ?? "[]") as unknown[];
    const answer = this.options.natives?.get(name);
    const reply = (value: unknown) => {
      if (id === 0) return;
      if (message.stream) return this.answer(id, true, JSON.stringify(value ?? null), true);
      this.answer(id, true, value === undefined ? "null" : JSON.stringify(value));
    };
    const end = () => this.answer(id, true, "", false);
    if (answer) {
      Promise.resolve()
        .then(() => answer(...args))
        .then((value) => {
          if (!message.stream) return reply(value);
          for (const item of (value as unknown[] | undefined) ?? []) reply(item);
          end();
        })
        .catch((error: unknown) =>
          this.answer(
            id,
            false,
            JSON.stringify({
              code: (error as { code?: string } | null)?.code ?? "error",
              message: messageOf(error),
            }),
          ),
        );
      return;
    }
    this.waiting.push({
      name,
      args,
      answer: reply,
      fail: (code, text) => this.answer(id, false, JSON.stringify({ code, message: text ?? code })),
      push: reply,
      end,
    });
  }

  private allows(kind: string, value: string): boolean {
    return this.options.grants === undefined || this.options.grants.includes(`${kind} ${value}`);
  }

  private allowsURL(kind: string, url: string): boolean {
    if (this.options.grants === undefined) return true;
    return this.options.grants.some((line) => {
      if (!line.startsWith(`${kind} `)) return false;
      const prefix = line.slice(kind.length + 1);
      return (
        url === prefix ||
        url.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) ||
        url.startsWith(`${prefix}?`)
      );
    });
  }

  private async fetch(id: number, message: Request): Promise<void> {
    const url = message.url ?? "";
    if (!this.allowsURL("net.fetch", url))
      return this.refuse(id, "refused", missing("net.fetch", origin(url)));
    this.fetched.push(url);
    const prefix = [...(this.options.fetches?.keys() ?? [])]
      .filter((candidate) => url.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0];
    const stub = prefix === undefined ? undefined : this.options.fetches!.get(prefix)!;
    if (stub && "fail" in stub)
      return this.answer(
        id,
        false,
        JSON.stringify({
          code: stub.fail,
          message: stub.message ?? `${stub.fail} (stubbed for ${prefix})`,
        }),
      );
    if (stub) {
      const body = stub.body ?? (stub.json === undefined ? "" : JSON.stringify(stub.json));
      const headers = Object.entries(
        stub.headers ?? (stub.json === undefined ? {} : { "content-type": "application/json" }),
      );
      return this.answer(
        id,
        true,
        JSON.stringify({ status: stub.status ?? 200, statusText: "", url, headers, body }),
      );
    }
    this.inFlight += 1;
    try {
      const response = await fetch(url, {
        method: message.method,
        headers: message.headers,
        body: message.body ?? undefined,
      });
      const fetched = {
        status: response.status,
        statusText: response.statusText,
        url: response.url,
        headers: [...response.headers],
        body: await response.text(),
      };
      this.answer(id, true, JSON.stringify(fetched));
    } catch (error) {
      // Node's fetch fails with "fetch failed", and the reason as its cause.
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      const code = cause?.code ?? "";
      this.refuse(
        id,
        /TIMEOUT/.test(code)
          ? "timeout"
          : /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(code)
            ? "offline"
            : "error",
        cause?.message ?? messageOf(error),
      );
    } finally {
      this.inFlight -= 1;
    }
  }

  private openSocket(id: number, message: Request): void {
    const url = message.url ?? "";
    if (!this.allowsURL("net.websocket", url))
      return this.refuse(id, "refused", missing("net.websocket", origin(url)));
    const socket = new NodeWebSocket(url, {
      protocols: message.protocols ?? [],
      headers: message.headers ?? [],
    });
    this.sockets.set(id, socket);
    const news = (value: object, more = true) => this.answer(id, true, JSON.stringify(value), more);
    socket.onopen = () => news({ type: "open" });
    socket.onmessage = (event) => news({ type: "message", data: String(event.data) });
    socket.onerror = () => news({ type: "error" });
    socket.onclose = (event) => {
      this.sockets.delete(id);
      news({ type: "close", code: event.code, reason: event.reason }, false);
    };
  }

  private sqlite(id: number, message: Request): void {
    try {
      if (message.op === "sqlite.open") {
        const path = message.path ?? "";
        if (!this.allows("sqlite.open", path))
          return this.refuse(id, "refused", missing("sqlite.open", path));
        this.lastDatabase += 1;
        const handle = this.lastDatabase;
        this.databases.set(
          handle,
          new DatabaseSync(this.options.storage ? this.file(path) : ":memory:"),
        );
        return this.answer(id, true, String(handle));
      }
      const db = this.databases.get(message.db ?? 0);
      if (!db) return this.refuse(id, "error", "The database is closed");
      const params = message.params ?? [];
      switch (message.op) {
        case "sqlite.exec":
          db.exec(message.sql ?? "");
          return this.answer(id, true, "null");
        case "sqlite.run": {
          const result = db.prepare(message.sql ?? "").run(...params);
          return this.answer(
            id,
            true,
            JSON.stringify({
              changes: result.changes,
              lastInsertRowid: Number(result.lastInsertRowid),
            }),
          );
        }
        case "sqlite.all":
          return this.answer(
            id,
            true,
            JSON.stringify(db.prepare(message.sql ?? "").all(...params)),
          );
        default:
          db.close();
          this.databases.delete(message.db ?? 0);
          return this.answer(id, true, "null");
      }
    } catch (error) {
      this.refuse(id, "error", messageOf(error));
    }
  }

  private file(path: string): string {
    if (!path.startsWith("app:/") || path.split("/").includes(".."))
      throw new Error(`${path} must start with app:/ and stay in the app's storage`);
    const file = join(this.options.storage!, path.slice(5));
    mkdirSync(dirname(file), { recursive: true });
    return file;
  }

  /** Secrets and key-value files: in memory, or as files under storage. */
  private stored(id: number, folder: string, message: Request): void {
    const key = `${folder}/${encodeURIComponent(message.name ?? "")}`;
    const file = this.options.storage ? join(this.options.storage, key) : null;
    if (message.op.endsWith(".get")) {
      const value = file
        ? existsSync(file)
          ? readFileSync(file, "utf8")
          : null
        : (this.memory.get(key) ?? null);
      return this.answer(id, true, JSON.stringify(value));
    }
    if (message.op.endsWith(".set")) {
      if (file) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, message.value ?? "");
      } else this.memory.set(key, message.value ?? "");
    } else if (file) rmSync(file, { force: true });
    else this.memory.delete(key);
    this.answer(id, true, "null");
  }
}

function missing(kind: string, value: string): string {
  return `The core needs the grant "${kind} ${value}": add it to the grants its entry file exports`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
