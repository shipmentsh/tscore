import type { Answer, CoreMessage } from "./messages.ts";

/** Node's WebSocket, which takes headers as well as protocols, though the DOM's type says only protocols. */
const NodeWebSocket = WebSocket as unknown as new (
  url: string,
  options: { protocols: string[]; headers: [string, string][] },
) => WebSocket;

/** The core's open sockets, by the id of the request that opened each. */
export class Sockets {
  private sockets = new Map<number, WebSocket>();
  private answer: Answer;

  constructor(answer: Answer) {
    this.answer = answer;
  }

  /** Opens a socket, and answers the request with its news until it closes. */
  open(id: number, url: string, message: CoreMessage): void {
    const socket = new NodeWebSocket(url, {
      protocols: message.protocols ?? [],
      headers: message.headers ?? [],
    });
    this.sockets.set(id, socket);
    const news = (value: object, more = true) => this.answer(id, true, JSON.stringify(value), more);
    const closed = (event: CloseEvent) => {
      this.sockets.delete(id);
      news({ type: "close", code: event.code, reason: event.reason }, false);
    };
    socket.onopen = () => news({ type: "open" });
    socket.binaryType = "arraybuffer";
    socket.onmessage = (event) =>
      news({
        type: "message",
        data:
          typeof event.data === "string"
            ? event.data
            : new TextDecoder().decode(event.data as ArrayBuffer),
      });
    socket.onerror = () => news({ type: "error" });
    socket.onclose = closed;
  }

  send(message: CoreMessage): void {
    this.sockets.get(message.socket ?? 0)?.send(message.data ?? "");
  }

  close(message: CoreMessage): void {
    this.sockets.get(message.socket ?? 0)?.close(message.code ?? 1000, message.reason ?? "");
  }
}
