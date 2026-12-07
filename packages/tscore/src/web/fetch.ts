import { fromBase64, toBase64 } from "../bytes.ts";
import { forget, hostError, open } from "../host/requests.ts";
import { post } from "../host/send.ts";
import { copyOf, Headers, type HeadersInit } from "./headers.ts";

export type BodyInit = string | Uint8Array;
export type RequestInit = {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  signal?: AbortSignal | null;
};

export class Request {
  url: string;
  method: string;
  headers: Headers;
  body: string | Uint8Array | null;
  signal: AbortSignal | null;

  constructor(input: string | URL | Request, init?: RequestInit) {
    const base = typeof input === "string" || input instanceof URL ? null : input;
    this.url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.method = (init?.method ?? base?.method ?? "GET").toUpperCase();
    this.headers = init?.headers !== undefined ? new Headers(init.headers) : copyOf(base?.headers);
    const body = init?.body ?? base?.body ?? null;
    this.body = body;
    this.signal = init?.signal !== undefined ? init.signal : (base?.signal ?? null);
  }
}

export type ResponseInit = { status?: number; statusText?: string; headers?: HeadersInit };

export class Response {
  status: number;
  statusText: string;
  headers: Headers;
  url: string = "";
  bodyUsed: boolean = false;
  private body: string | Uint8Array<ArrayBuffer>;

  constructor(body?: BodyInit | null, init?: ResponseInit) {
    this.body = body instanceof Uint8Array ? new Uint8Array(body) : (body ?? "");
    this.status = init?.status ?? 200;
    this.statusText = init?.statusText ?? "";
    this.headers = new Headers(init?.headers);
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  async text(): Promise<string> {
    const body = this.read();
    return typeof body === "string" ? body : new TextDecoder().decode(body);
  }

  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    const body = this.read();
    return typeof body === "string" ? new TextEncoder().encode(body) : body;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return (await this.bytes()).buffer;
  }

  private read(): string | Uint8Array<ArrayBuffer> {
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
  /** The body as text, or as base64 in bytes when it isn't UTF-8. */
  body?: string;
  bytes?: string;
};

export async function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const signal = request.signal;
  signal?.throwIfAborted();
  const message = {
    op: "fetch",
    url: request.url,
    method: request.method,
    headers: request.headers.entries(),
    ...(request.body instanceof Uint8Array
      ? { bytes: toBase64(request.body) }
      : { body: request.body }),
  };
  const raw = await new Promise<string>((resolve, reject) => {
    let id = 0;
    const cancel = () => {
      forget(id);
      post(JSON.stringify({ op: "fetch.cancel", target: id }));
      reject(signal?.reason);
    };
    // Listened to first, so a host that answers at once still removes it.
    signal?.addEventListener("abort", cancel);
    id = open(JSON.stringify(message), (ok, value) => {
      signal?.removeEventListener("abort", cancel);
      if (ok) resolve(value);
      else reject(hostError(value));
    });
  });
  const fetched = JSON.parse(raw) as Fetched;
  const body = fetched.bytes === undefined ? (fetched.body ?? "") : fromBase64(fetched.bytes);
  const response = new Response(body, {
    status: fetched.status,
    statusText: fetched.statusText,
  });
  for (const [name, value] of fetched.headers) response.headers.append(name, value);
  response.url = fetched.url;
  return response;
}
