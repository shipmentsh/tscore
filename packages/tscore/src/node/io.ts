import { fromNetwork, networkFailure, stubbed } from "./fetch.ts";
import { needs, needsURL } from "./grants.ts";
import type { NodeHost } from "./host.ts";
import { messageOf, type Answer, type CoreMessage, type NodeHostOptions } from "./messages.ts";
import { callNative } from "./natives.ts";
import { Databases } from "./sqlite.ts";
import { Stored } from "./stored.ts";
import { Sockets } from "./websocket.ts";

/** Answers the core's requests with Node's own fetch, WebSocket, timers and node:sqlite, and records them on the host. */
export class IO {
  private host: NodeHost;
  private options: NodeHostOptions;
  private receive: (json: string) => void;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** On a later turn, as a native host's inbox would. */
  private readonly answer: Answer = (id, ok, value, more = false) => {
    const message = JSON.stringify(more ? { id, ok, value, more } : { id, ok, value });
    setTimeout(() => this.receive(message), 0);
  };
  private sockets = new Sockets(this.answer);
  private databases: Databases;
  private stored: Stored;

  constructor(host: NodeHost, options: NodeHostOptions, receive: (json: string) => void) {
    this.host = host;
    this.options = options;
    this.receive = receive;
    this.databases = new Databases(options.storage);
    this.stored = new Stored(options.storage);
  }

  /** Answers an I/O request of the core's. */
  handle(message: CoreMessage): void {
    const id = message.id ?? 0;
    const grants = this.options.grants;
    switch (message.op) {
      case "timer":
        return this.startTimer(id, message.ms ?? 0);
      case "cancel":
        return this.cancelTimer(message.target ?? 0);
      case "fetch":
        void this.fetch(id, message);
        return;
      case "websocket.open": {
        const url = message.url ?? "";
        if (this.refused(id, needsURL(grants, "net.websocket", url))) return;
        return this.sockets.open(id, url, message);
      }
      case "websocket.send":
        return this.sockets.send(message);
      case "websocket.close":
        return this.sockets.close(message);
      case "sqlite.open": {
        const path = message.path ?? "";
        if (this.refused(id, needs(grants, "sqlite.open", path))) return;
        return this.attempt(id, () => this.databases.open(path));
      }
      case "sqlite.exec":
      case "sqlite.run":
      case "sqlite.all":
      case "sqlite.close":
        return this.attempt(id, () => this.databases.run(message));
      case "secret.get":
      case "secret.set":
      case "secret.delete":
        if (this.refused(id, needs(grants, "secret.keep", message.name ?? ""))) return;
        return this.answer(id, true, this.stored.run("secrets", message));
      case "kv.get":
      case "kv.set":
      case "kv.delete":
        return this.answer(id, true, this.stored.run("kv", message));
      case "native":
        return callNative(this.answer, id, message, this.options.natives, this.host.waiting);
      case "native.stop":
        return this.answer(message.target ?? 0, true, "", false);
      default:
        return this.refuse(id, "invalid", `The host has no handler for ${message.op}`);
    }
  }

  private startTimer(id: number, ms: number): void {
    const fire = () => this.timers.delete(id) && this.answer(id, true, "");
    this.timers.set(id, setTimeout(fire, ms));
  }

  private cancelTimer(target: number): void {
    clearTimeout(this.timers.get(target));
    this.timers.delete(target);
  }

  private async fetch(id: number, message: CoreMessage): Promise<void> {
    const url = message.url ?? "";
    if (this.refused(id, needsURL(this.options.grants, "net.fetch", url))) return;
    this.host.fetched.push(url);
    const stub = stubbed(url, this.options.fetches);
    if (stub) return this.answer(id, stub.ok, stub.value);
    this.host.inFlight += 1;
    try {
      this.answer(id, true, await fromNetwork(url, message));
    } catch (error) {
      const failed = networkFailure(error);
      this.refuse(id, failed.code, failed.message);
    } finally {
      this.host.inFlight -= 1;
    }
  }

  private refuse(id: number, code: string, message: string): void {
    this.host.failures.push(`${code}: ${message}`);
    this.answer(id, false, JSON.stringify({ code, message }));
  }

  /** Refuses the request when it needs a grant the core doesn't have. */
  private refused(id: number, need: string | null): boolean {
    if (need === null) return false;
    this.refuse(id, "refused", need);
    return true;
  }

  /** Answers with what work gives, or refuses with why it threw. */
  private attempt(id: number, work: () => string): void {
    try {
      this.answer(id, true, work());
    } catch (error) {
      this.refuse(id, "error", messageOf(error));
    }
  }
}
