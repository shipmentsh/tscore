import { ask } from "../host/requests.ts";
import { copyOf, Headers, type HeadersInit } from "./headers.ts";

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
