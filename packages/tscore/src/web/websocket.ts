import { CoreError } from "../host/errors.ts";
import { forget, open } from "../host/requests.ts";
import { post } from "../host/send.ts";
import type { HeadersInit } from "./headers.ts";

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

function optionsOf(protocols?: string | string[] | WebSocketOptions): WebSocketOptions {
  if (typeof protocols === "string") return { protocols: [protocols] };
  if (Array.isArray(protocols)) return { protocols };
  return protocols ?? {};
}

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
    const options = optionsOf(protocols);
    this.socket = open(
      JSON.stringify({
        op: "websocket.open",
        url: this.url,
        protocols: options.protocols ?? [],
        headers: Object.entries(options.headers ?? {}),
      }),
      (ok, value) => this.answered(ok, value),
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

  private answered(ok: boolean, value: string): void {
    if (ok) return this.news(JSON.parse(value) as SocketNews);
    this.onerror?.(new Event("error"));
    this.closed(1006, "", false);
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
