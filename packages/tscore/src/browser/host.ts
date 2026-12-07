// The host for a core imported into a web page: it answers the same requests a native host does, kv and secrets from
// IndexedDB, SQLite and files from the owner tab's worker. fetch, WebSocket and setTimeout are the browser's own.
import { fromBase64, toBase64, unwired, wired } from "../bytes.ts";
import { writes } from "../host/changes.ts";
import { answerCrypto, type CryptoRequest } from "../host/crypto.ts";
import { CoreError } from "../host/errors.ts";
import { appSegments as segments } from "../host/paths.ts";
import { receive } from "../host/receive.ts";
import { forget } from "../host/requests.ts";
import { keys, get, put, remove } from "./idb.ts";
import { inWorker } from "./owner.ts";
import { deleteSecret, getSecret, setSecret } from "./secrets.ts";
import { watchSystem } from "./system.ts";

type Request = {
  op: string;
  id?: number;
  level?: "debug" | "info" | "warn" | "error";
  message?: string;
  name?: string;
  value?: string;
  ms?: number;
  path?: string;
  db?: number;
  sql?: string;
  params?: unknown[];
  data?: string;
};

declare global {
  var send: (message: string) => void;
}

const inBrowser = typeof window !== "undefined" && typeof document !== "undefined";
const databases = new Map<number, string>();
let lastDatabase = 0;
// Tells the other tabs which database this one wrote, so their cores' onChange listeners run too.
let otherTabs: BroadcastChannel | null = null;

export function startWebHost(): void {
  globalThis.send = (message) => void handle(JSON.parse(message) as Request);
  if (!inBrowser) return;
  watchSystem((news) => receive(JSON.stringify({ id: -1, ...news })));
  otherTabs = new BroadcastChannel("tscore-writes");
  otherTabs.onmessage = ({ data }: MessageEvent<string>) =>
    receive(JSON.stringify({ id: -1, changed: data }));
}

async function handle(request: Request): Promise<void> {
  if (request.op === "log") {
    console[request.level ?? "info"](request.message);
    return;
  }
  // On the server, storage waits for the browser: a core's start-up reads run there, and the page renders initial values.
  if (!inBrowser && /^(kv|secret|sqlite|file)\./.test(request.op)) {
    if (request.id !== undefined) forget(request.id);
    return;
  }
  const id = request.id ?? 0;
  const path = request.db === undefined ? undefined : databases.get(request.db);
  try {
    const value = await answer(request);
    if (path !== undefined && request.sql !== undefined && writes(request.sql))
      otherTabs?.postMessage(`app:${path}`);
    // A notice has id 0 and gets no answer.
    if (id !== 0) receive(JSON.stringify({ id, ok: true, value: JSON.stringify(value ?? null) }));
  } catch (error) {
    const code = error instanceof CoreError ? error.code : "error";
    const message = error instanceof Error ? error.message : String(error);
    if (id === 0) console.warn(`tscore: ${request.op} failed: ${message}`);
    else receive(JSON.stringify({ id, ok: false, value: JSON.stringify({ code, message }) }));
  }
}

async function answer(request: Request): Promise<unknown> {
  const { op, name = "" } = request;
  if (op === "native")
    throw new CoreError(
      "unavailable",
      `Nothing implements ${name} here: give it one with provide()`,
    );
  switch (op) {
    case "timer":
      return await new Promise((resolve) => setTimeout(resolve, request.ms ?? 0));
    case "cancel":
      return null; // Only scheduler.yield() sends timers here, and it never cancels one.
    case "kv.get":
      return ((await get("kv", name)) as string | undefined) ?? null;
    case "kv.set":
      return await put("kv", name, request.value ?? "");
    case "kv.delete":
      return await remove("kv", name);
    case "kv.keys":
      return await keys("kv");
    case "secret.get":
      return await getSecret(name);
    case "secret.set":
      return await setSecret(name, request.value ?? "");
    case "secret.delete":
      return await deleteSecret(name);
    case "crypto.digest":
    case "crypto.hmac":
    case "crypto.encrypt":
    case "crypto.decrypt":
    case "crypto.pbkdf2":
    case "crypto.generate":
    case "crypto.sign":
    case "crypto.verify":
    case "crypto.derive":
      return JSON.parse(await answerCrypto(request as unknown as CryptoRequest));
    case "sqlite.open":
      databases.set(++lastDatabase, `/${segments(request.path ?? "").join("/")}`);
      return lastDatabase;
    case "sqlite.close":
      databases.delete(request.db ?? 0);
      return null;
    case "sqlite.exec":
      return await inWorker({ op, path: database(request), sql: request.sql ?? "" });
    case "sqlite.run":
    case "sqlite.get":
    case "sqlite.all": {
      const params = (request.params ?? []).map(unwired);
      const value = await inWorker({ op, path: database(request), sql: request.sql ?? "", params });
      if (op === "sqlite.run") return value;
      if (op === "sqlite.get")
        return value === null ? null : cells(value as Record<string, unknown>);
      return (value as Record<string, unknown>[]).map(cells);
    }
    case "file.read": {
      const bytes = (await inWorker({
        op,
        path: segments(request.path ?? ""),
      })) as Uint8Array | null;
      return bytes === null ? null : toBase64(bytes);
    }
    case "file.write":
      return await inWorker({
        op,
        path: segments(request.path ?? ""),
        data: fromBase64(request.data ?? ""),
      });
    case "file.list":
    case "file.delete":
      return await inWorker({ op, path: segments(request.path ?? "") });
    default:
      throw new CoreError("invalid", `The browser host has no handler for ${op}`);
  }
}

function database(request: Request): string {
  const path = databases.get(request.db ?? 0);
  if (path === undefined) throw new CoreError("invalid", "The database is closed");
  return path;
}

function cells(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row))
    out[column] = typeof value === "bigint" ? Number(value) : wired(value);
  return out;
}
