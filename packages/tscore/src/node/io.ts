import { answerCrypto, type CryptoRequest } from "../host/crypto.ts";
import { CoreError } from "../host/errors.ts";
import { appSegments } from "../host/paths.ts";
import { fromNetwork, networkFailure, stubbed } from "./fetch.ts";
import { Files } from "./files.ts";
import { needs, needsFolder, needsURL } from "./grants.ts";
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
  private fetches = new Map<number, AbortController>();
  /** On a later turn, as a native host's inbox would. */
  private readonly answer: Answer = (id, ok, value, more = false) => {
    const message = JSON.stringify(more ? { id, ok, value, more } : { id, ok, value });
    setTimeout(() => this.receive(message), 0);
  };
  private sockets = new Sockets(this.answer);
  private databases: Databases;
  private stored: Stored;
  private files: Files;

  constructor(host: NodeHost, options: NodeHostOptions, receive: (json: string) => void) {
    this.host = host;
    this.options = options;
    this.receive = receive;
    this.databases = new Databases(options.storage);
    this.stored = new Stored(options.storage);
    this.files = new Files(options.storage);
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
      case "fetch.cancel":
        this.fetches.get(message.target ?? 0)?.abort();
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
        if (this.invalid(id, path)) return;
        if (this.refused(id, needs(grants, "sqlite.open", path))) return;
        return this.attempt(id, () => this.databases.open(path));
      }
      case "sqlite.exec":
      case "sqlite.run":
      case "sqlite.get":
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
      case "kv.keys":
        return this.answer(id, true, this.stored.run("kv", message));
      case "file.read":
      case "file.write":
      case "file.list":
      case "file.delete":
        if (this.invalid(id, message.path ?? "")) return;
        if (this.refused(id, needsFolder(grants, "files.keep", message.path ?? ""))) return;
        return this.attempt(id, () => this.files.run(message));
      case "crypto.digest":
      case "crypto.hmac":
      case "crypto.encrypt":
      case "crypto.decrypt":
      case "crypto.pbkdf2":
      case "crypto.generate":
      case "crypto.sign":
      case "crypto.verify":
      case "crypto.derive":
        void this.crypto(id, message as unknown as CryptoRequest);
        return;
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
    const controller = new AbortController();
    this.fetches.set(id, controller);
    this.host.inFlight += 1;
    try {
      this.answer(
        id,
        true,
        await fromNetwork(url, message, this.options.grants, controller.signal),
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      const failed = networkFailure(error);
      this.refuse(id, failed.code, failed.message);
    } finally {
      this.fetches.delete(id);
      this.host.inFlight -= 1;
    }
  }

  /** A failed decryption is the app's answer, not the host's failure, so it isn't recorded as one. */
  private async crypto(id: number, request: CryptoRequest): Promise<void> {
    try {
      this.answer(id, true, await answerCrypto(request));
    } catch (error) {
      const code = error instanceof CoreError ? error.code : "failed";
      this.answer(id, false, JSON.stringify({ code, message: messageOf(error) }));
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

  /** Refuses an app:/ path that leaves the app's storage, before its grant is checked, as every host does. */
  private invalid(id: number, path: string): boolean {
    try {
      appSegments(path);
      return false;
    } catch (error) {
      this.refuse(id, "invalid", messageOf(error));
      return true;
    }
  }

  /** Answers with what work gives, or refuses with why it threw. */
  private attempt(id: number, work: () => string): void {
    try {
      this.answer(id, true, work());
    } catch (error) {
      this.refuse(id, error instanceof CoreError ? error.code : "error", messageOf(error));
    }
  }
}
