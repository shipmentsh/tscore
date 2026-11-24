// The web's own functions, answered by the host. The CLI imports these into each core file that uses them.
import { ask, CoreError, forget, log, nextID, open, post } from "./host.ts";

/** Timers that haven't fired, and each interval's next timer. Interval ids come from the same count, so either clear works for both, as on the web. */
const timers = new Set<number>();
const intervals = new Map<number, number>();

export function setTimeout(run: () => void, ms: number = 0): number {
  const id = open(JSON.stringify({ op: "timer", ms: ms > 0 ? ms : 0 }), () => {
    if (timers.delete(id)) run();
  });
  timers.add(id);
  return id;
}

export function setInterval(run: () => void, ms: number = 0): number {
  const interval = nextID();
  const tick = () => {
    if (!intervals.has(interval)) return;
    intervals.set(interval, setTimeout(tick, ms));
    run();
  };
  intervals.set(interval, setTimeout(tick, ms));
  return interval;
}

export function clearTimeout(id: number | undefined): void {
  if (id === undefined) return;
  const timer = intervals.get(id) ?? id;
  intervals.delete(id);
  if (!timers.delete(timer)) return;
  forget(timer);
  post(JSON.stringify({ op: "cancel", target: timer }));
}

export function clearInterval(id: number | undefined): void {
  clearTimeout(id);
}

// scriptc can't compile a union of a class and a record, so Headers is made from a record only.
export type HeadersInit = Record<string, string>;

export class Headers {
  private list: [string, string][] = [];

  constructor(init?: HeadersInit) {
    if (init === undefined) return;
    for (const [name, value] of Object.entries(init)) this.append(name, value);
  }

  append(name: string, value: string): void {
    this.list.push([name.toLowerCase(), value]);
  }

  set(name: string, value: string): void {
    this.delete(name);
    this.append(name, value);
  }

  get(name: string): string | null {
    const key = name.toLowerCase();
    const values = this.list.filter((entry) => entry[0] === key).map((entry) => entry[1]);
    return values.length === 0 ? null : values.join(", ");
  }

  has(name: string): boolean {
    return this.get(name) !== null;
  }

  delete(name: string): void {
    const key = name.toLowerCase();
    this.list = this.list.filter((entry) => entry[0] !== key);
  }

  entries(): [string, string][] {
    return this.list.slice();
  }

  /** Each Set-Cookie header on its own, which get() would join with commas. */
  getSetCookie(): string[] {
    return this.list.filter((entry) => entry[0] === "set-cookie").map((entry) => entry[1]);
  }

  forEach(run: (value: string, name: string) => void): void {
    for (const [name, value] of this.list) run(value, name);
  }
}

function copyOf(headers: Headers | undefined): Headers {
  const copy = new Headers();
  if (headers !== undefined)
    for (const [name, value] of headers.entries()) copy.append(name, value);
  return copy;
}

export type RequestInit = { method?: string; headers?: HeadersInit; body?: string | null };

export class Request {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;

  constructor(input: string | URL | Request, init?: RequestInit) {
    const base = typeof input === "string" || input instanceof URL ? null : input;
    this.url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.method = (init?.method ?? base?.method ?? "GET").toUpperCase();
    this.headers = init?.headers !== undefined ? new Headers(init.headers) : copyOf(base?.headers);
    this.body = init?.body ?? base?.body ?? null;
  }
}

export type ResponseInit = { status?: number; statusText?: string; headers?: HeadersInit };

export class Response {
  status: number;
  statusText: string;
  headers: Headers;
  url: string = "";
  bodyUsed: boolean = false;
  private body: string;

  constructor(body?: string | null, init?: ResponseInit) {
    this.body = body ?? "";
    this.status = init?.status ?? 200;
    this.statusText = init?.statusText ?? "";
    this.headers = new Headers(init?.headers);
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  async text(): Promise<string> {
    if (this.bodyUsed) throw new TypeError("Body has already been read");
    this.bodyUsed = true;
    return this.body;
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text()) as unknown;
  }

  clone(): Response {
    if (this.bodyUsed) throw new TypeError("Body has already been read");
    const copy = new Response(this.body, { status: this.status, statusText: this.statusText });
    copy.headers = copyOf(this.headers);
    copy.url = this.url;
    return copy;
  }
}

type Fetched = {
  status: number;
  statusText: string;
  url: string;
  headers: [string, string][];
  body: string;
};

export async function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const message = {
    op: "fetch",
    url: request.url,
    method: request.method,
    headers: request.headers.entries(),
    body: request.body,
  };
  const fetched = JSON.parse(await ask(JSON.stringify(message))) as Fetched;
  const response = new Response(fetched.body, {
    status: fetched.status,
    statusText: fetched.statusText,
  });
  for (const [name, value] of fetched.headers) response.headers.append(name, value);
  response.url = fetched.url;
  return response;
}

export class Event {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
}

export class MessageEvent extends Event {
  data: string;
  constructor(type: string, data: string) {
    super(type);
    this.data = data;
  }
}

export class CloseEvent extends Event {
  code: number;
  reason: string;
  wasClean: boolean;
  constructor(type: string, code: number, reason: string, wasClean: boolean) {
    super(type);
    this.code = code;
    this.reason = reason;
    this.wasClean = wasClean;
  }
}

export type WebSocketOptions = { protocols?: string[]; headers?: HeadersInit };

type SocketNews = { type: string; data?: string; code?: number; reason?: string };

export class WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  url: string;
  readyState: number = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private socket: number;

  /** As in Node and Bun, options can carry headers for the opening request, such as a session's Cookie, which a browser sends itself. */
  constructor(url: string | URL, protocols?: string | string[] | WebSocketOptions) {
    this.url = url instanceof URL ? url.href : url;
    let list: string[] = [];
    let headers: HeadersInit = {};
    if (typeof protocols === "string") list = [protocols];
    else if (Array.isArray(protocols)) list = protocols;
    else if (protocols !== undefined) {
      list = protocols.protocols ?? [];
      headers = protocols.headers ?? {};
    }
    this.socket = open(
      JSON.stringify({
        op: "websocket.open",
        url: this.url,
        protocols: list,
        headers: Object.entries(headers),
      }),
      (ok, value) => {
        if (!ok) {
          this.onerror?.(new Event("error"));
          return this.closed(1006, "", false);
        }
        this.news(JSON.parse(value) as SocketNews);
      },
    );
  }

  send(data: string): void {
    if (this.readyState !== WebSocket.OPEN)
      throw new CoreError("invalid", "The WebSocket isn't open");
    post(JSON.stringify({ op: "websocket.send", socket: this.socket, data }));
  }

  close(code: number = 1000, reason: string = ""): void {
    if (this.readyState >= WebSocket.CLOSING) return;
    this.readyState = WebSocket.CLOSING;
    post(JSON.stringify({ op: "websocket.close", socket: this.socket, code, reason }));
  }

  private news(news: SocketNews): void {
    if (news.type === "open") {
      this.readyState = WebSocket.OPEN;
      this.onopen?.(new Event("open"));
    } else if (news.type === "message") {
      this.onmessage?.(new MessageEvent("message", news.data ?? ""));
    } else if (news.type === "error") {
      this.onerror?.(new Event("error"));
    } else {
      this.closed(news.code ?? 1005, news.reason ?? "", news.code === 1000);
    }
  }

  private closed(code: number, reason: string, wasClean: boolean): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    forget(this.socket);
    this.onclose?.(new CloseEvent("close", code, reason, wasClean));
  }
}

function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function write(level: "debug" | "info" | "warn" | "error", data: unknown[]): void {
  log(level, data.map(format).join(" "));
}

export const console = {
  log: (...data: unknown[]): void => write("info", data),
  info: (...data: unknown[]): void => write("info", data),
  debug: (...data: unknown[]): void => write("debug", data),
  warn: (...data: unknown[]): void => write("warn", data),
  error: (...data: unknown[]): void => write("error", data),
};

/**
 * crypto and performance as values, for code that tests for their members before calling them. A library build
 * refuses the built-in objects as values, since they reach crypto.subtle and the event loop; direct calls are its own.
 */
export const crypto = {
  getRandomValues: (array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
    globalThis.crypto.getRandomValues(array),
  randomUUID: (): string => globalThis.crypto.randomUUID(),
};

export const performance = {
  now: (): number => globalThis.performance.now(),
};
