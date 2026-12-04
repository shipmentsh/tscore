import { receive } from "../host/receive.ts";
import { IO } from "./io.ts";
import type { CoreMessage, NodeHostOptions, WaitingNative } from "./messages.ts";

/** The core's host in Node: drives the core as an app would, and keeps what it sent and what it met. */
export class NodeHost {
  /** Native calls with no answer set up, oldest first. */
  readonly waiting: WaitingNative[] = [];
  /** Fetches made, by URL. */
  readonly fetched: string[] = [];
  /** Failures nobody arranged: requests the host refused, and errors the core logged. */
  readonly failures: string[] = [];
  /** Requests still being answered, such as a fetch to the network. */
  inFlight = 0;
  /** Every state and event the core sent, oldest first. */
  readonly values: CoreMessage[] = [];

  private options: NodeHostOptions;
  private receive: (json: string) => void;
  private calls = new Map<
    number,
    { resolve: (value: string) => void; reject: (error: Error) => void }
  >();
  private lastCall = 1000000;
  private lastModel = 0;
  private io: IO;

  constructor(options: NodeHostOptions) {
    this.options = options;
    this.receive = options.receive ?? receive;
    this.io = new IO(this, options, this.receive);
    const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
    this.system({ platform: "node", locale, timeZone });
  }

  /** Calls an exported function with its arguments, as the Swift or Kotlin API would. */
  call(name: string, args: unknown[] = []): Promise<string> {
    return this.request({ call: name, args: JSON.stringify(args) });
  }

  /** Tells the core what the device says: whether the app is active, and whether there's a network. */
  system(news: {
    active?: boolean;
    online?: boolean;
    platform?: string;
    appVersion?: string;
    locale?: string;
    timeZone?: string;
  }): void {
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

  /** Answers a message the core sent. */
  handle(message: CoreMessage): void {
    switch (message.op) {
      case "reply":
      case "fail":
        return this.settle(message);
      case "state":
      case "event":
        this.values.push(message);
        return this.options.onMessage?.(message);
      case "log":
        return this.log(message);
      default:
        return this.io.handle(message);
    }
  }

  private request(message: object): Promise<string> {
    this.lastCall += 1;
    const id = this.lastCall;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.receive(JSON.stringify({ id, ...message }));
    });
  }

  private settle(message: CoreMessage): void {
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

  private log(message: CoreMessage): void {
    if (message.level === "error") this.failures.push(message.message ?? "");
    if (this.options.onMessage) return this.options.onMessage(message);
    console.log(`[${message.level}] ${message.message}`);
  }
}
