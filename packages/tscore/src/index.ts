import {
  ask,
  CoreError,
  describe,
  log,
  open,
  post,
  sendValue,
  serveBackground,
  serveCall,
  serveInput,
  serveModel,
  serveOpen,
  serveRestore,
  serveSystem,
  type Calls,
  type Part,
} from "./host.ts";

export { CoreError, receive } from "./host.ts";
export type { Calls, CoreFailure, Part } from "./host.ts";

type Listener = (json: string, echo: number) => void;
type Watch = (listener: Listener) => () => void;

/**
 * How to follow something a derived value can depend on, and what stands for it. A function rather than an object:
 * scriptc holds an object typed by an interface or a generic's base untyped, and its class loses its typed calls.
 */
type Source = (change: () => void) => () => void;

/** The sources read while a derived value computes, so it knows what to follow. */
let reading: Source[] | null = null;

/** How to stop the derived values made while a screen model opens, so closing it stops them. */
let opening: (() => void)[] | null = null;

/** Runs compute, and gives what it returned with the sources it read. */
function tracked<T>(compute: () => T): { value: T; read: Source[] } {
  const outer = reading;
  const read: Source[] = [];
  reading = read;
  try {
    return { value: compute(), read };
  } finally {
    reading = outer;
  }
}

/** What State and Derived share: the native side's listeners, and the derived values that follow them. Lists are copied on change, so a notify can walk them as they were. */
class Watched<T> {
  protected value: T;
  /** The value as JSON, or null until a listener needs it. */
  protected json: string | null = null;
  private listeners: Listener[] = [];
  private changes: (() => void)[] = [];
  private readonly source: Source = (change) => {
    this.changes = [...this.changes, change];
    return () => {
      this.changes = this.changes.filter((other) => other !== change);
    };
  };

  constructor(value: T) {
    this.value = value;
  }

  get(): T {
    if (reading !== null) reading.push(this.source);
    return this.value;
  }

  /** @internal The generated entry watches each exported value. */
  watch(listener: Listener): () => void {
    this.listeners = [...this.listeners, listener];
    listener(this.encoded(), 0);
    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener);
    };
  }

  protected encoded(): string {
    const json = this.json ?? encode(this.value);
    this.json = json;
    return json;
  }

  /** Tells the native side about the value, and, when it changed, the derived values that follow it. */
  protected notify(echo: number, changed: boolean): void {
    const listeners = this.listeners;
    if (listeners.length > 0) {
      const json = this.encoded();
      for (const listener of listeners) listener(json, echo);
    }
    if (changed) for (const change of this.changes) change();
  }
}

/** A value that changes. Swift gets an @Observable property and Kotlin a StateFlow, updated on the UI thread. */
export class State<T> extends Watched<T> {
  set(next: T): void {
    this.change(next, 0);
  }

  update(change: (value: T) => T): void {
    this.set(change(this.value));
  }

  /** @internal echo is the native side's number for the input that made this change, or 0. */
  change(next: T, echo: number): void {
    const same = next === this.value;
    if (same && echo === 0) return;
    if (!same) {
      this.value = next;
      this.json = null;
    }
    this.notify(echo, !same);
  }
}

/** A value the UI writes, such as a draft or a search. Swift and Kotlin can set it; their change shows at once on their side. */
export class Input<T> extends State<T> {}

/** A value computed from others. It follows every state, input and derived it read last time, and changes when they do. */
export class Derived<T> extends Watched<T> {
  private compute: () => T;
  private sources: Source[] = [];
  private stops: (() => void)[] = [];
  private stopped = false;
  private readonly onChange = () => this.refresh();

  constructor(compute: () => T) {
    const first = tracked(compute);
    super(first.value);
    this.compute = compute;
    this.json = encode(first.value);
    this.follow(first.read);
    if (opening !== null) opening.push(() => this.stop());
  }

  /** Stops following its sources. A screen model's derived values stop when the model closes. */
  stop(): void {
    this.stopped = true;
    this.unfollow();
  }

  /** Follows each source read this time, keeping the subscriptions when they're the ones it has. */
  private follow(read: Source[]): void {
    const sources: Source[] = [];
    for (const source of read) if (!sources.includes(source)) sources.push(source);
    if (
      sources.length === this.sources.length &&
      sources.every((source, i) => source === this.sources[i])
    )
      return;
    this.unfollow();
    this.sources = sources;
    for (const source of sources) this.stops.push(source(this.onChange));
  }

  private unfollow(): void {
    for (const stop of this.stops) stop();
    this.stops = [];
    this.sources = [];
  }

  private refresh(): void {
    if (this.stopped) return;
    let next: { value: T; read: Source[] };
    try {
      next = tracked(this.compute);
    } catch (error) {
      log("error", `a derived value failed, so it keeps its last value: ${String(error)}`);
      return;
    }
    this.follow(next.read);
    const json = encode(next.value);
    if (json === this.json) return;
    this.value = next.value;
    this.json = json;
    this.notify(0, true);
  }
}

/** Things that happen once each. Swift gets an AsyncStream and Kotlin a Flow. */
export class Events<T> {
  private listeners: Listener[] = [];

  emit(value: T): void {
    const listeners = this.listeners;
    if (listeners.length === 0) return;
    const json = encode(value);
    for (const listener of listeners) listener(json, 0);
  }

  /** @internal */
  watch(listener: Listener): () => void {
    this.listeners = [...this.listeners, listener];
    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener);
    };
  }
}

/** Values a native interface keeps sending, such as locations. Stop it to tell the app to stop. */
export class Stream<T> {
  private listeners: ((value: T) => void)[] = [];
  private ended: (() => void)[] = [];
  private closer: (() => void) | null = null;

  on(listener: (value: T) => void): () => void {
    this.listeners = [...this.listeners, listener];
    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener);
    };
  }

  /** Called once the app ends the stream, or after stop(). */
  onEnd(listener: () => void): void {
    this.ended.push(listener);
  }

  /** Tells the app to stop. Values it sent before it heard are dropped. */
  stop(): void {
    const closer = this.closer;
    this.closer = null;
    if (closer !== null) closer();
  }

  /** @internal */
  start(closer: () => void): void {
    this.closer = closer;
  }

  /** @internal */
  push(value: T): void {
    if (this.closer === null) return;
    for (const listener of this.listeners) listener(value);
  }

  /** @internal */
  end(): void {
    this.closer = null;
    const ended = this.ended;
    this.ended = [];
    for (const listener of ended) listener();
  }
}

function encode<T>(value: T): string {
  return value === undefined ? "null" : JSON.stringify(value);
}

export type StateOptions<T> = {
  /** Written natively on every change and read at launch, so the first screen draws it before the core is ready. 256 KB at most. */
  keep?: boolean;
  /** Never kept, never shown by tscore state: tokens, health data. */
  private?: boolean;
  /** What SwiftUI and Compose previews show, written as a literal. */
  sample?: T;
};

export function state<T>(initial: T, options?: StateOptions<T>): State<T> {
  void options;
  return new State<T>(initial);
}

export function input<T>(initial: T, options?: Pick<StateOptions<T>, "sample">): Input<T> {
  void options;
  return new Input<T>(initial);
}

export function derived<T>(compute: () => T, options?: StateOptions<T>): Derived<T> {
  void options;
  return new Derived<T>(compute);
}

export function events<T>(): Events<T> {
  return new Events<T>();
}

export type ActionOptions = {
  /** How repeated calls behave: "latest" unless this says otherwise. */
  calls?: Calls;
  /** Run again with its last arguments after a dev reload, for calls the app makes once, such as opening a connection. */
  replay?: boolean;
};

/** Marks a function the UI calls with its options. tscore build reads them; the function is unchanged. */
export function action<F>(run: F, options?: ActionOptions): F {
  void options;
  return run;
}

/**
 * A native interface: the app implements it in Swift, Kotlin, C# or Rust and registers it at start. tscore build
 * replaces each call with the generated forwarder, so this body only runs where nothing replaced it.
 */
export function native<T>(name: string): T {
  throw new CoreError(
    "invalid",
    `native("${name}") runs only in a core tscore built, or under tscore/node`,
  );
}

/** Lets calls that are waiting run between the steps of long work. */
export const scheduler = {
  async yield(): Promise<void> {
    await ask(JSON.stringify({ op: "timer", ms: 0 }));
  },
};

/** What the device says about the app and the network, sent by the host as it changes. */
export const system = {
  /** False while the app is in the background, so a core can close its socket and flush writes. */
  active: new State<boolean>(true),
  /** False when the device has no network. Requests may still fail while it's true. */
  online: new State<boolean>(true),
};

serveSystem((active, online) => {
  if (active !== null) system.active.set(active);
  if (online !== null) system.online.set(online);
});

/** Work the app runs in the background (BGTaskScheduler, WorkManager) through runBackground(name, within). */
export function background(name: string, run: () => Promise<void>): void {
  serveBackground(name, run);
}

/** @internal Used by the entry the CLI generates. */
export const expose = {
  call(
    name: string,
    run: (args: string) => Promise<string>,
    calls: Calls,
    replay: boolean = false,
  ): void {
    serveCall(name, run, calls, replay);
  },
  state(name: string, watch: Watch, restore: (json: string) => void): void {
    watch((json, echo) => sendValue("state", 0, name, json, echo));
    serveRestore(name, restore);
  },
  input(name: string, watch: Watch, set: (json: string, echo: number) => void): void {
    watch((json, echo) => sendValue("state", 0, name, json, echo));
    serveInput(name, set);
    serveRestore(name, (json) => set(json, 0));
  },
  events(name: string, watch: Watch): void {
    watch((json) => sendValue("event", 0, name, json, 0));
  },
  /** A screen model: open makes one and lists its parts. The app picks its id, and releases it when the screen goes. */
  model(name: string, open: (args: string) => Part[]): void {
    serveOpen(name, (id, args) => openModel(name, open, id, args));
  },
  /** What tscore state hides and lists: private values, and the ones kept natively. */
  describe(values: { private: string[]; kept: string[] }): void {
    describe(values.private, values.kept);
  },
};

/** Makes a screen model and watches its values. If making it fails, what it started stops. */
function openModel(name: string, open: (args: string) => Part[], id: number, args: string): void {
  const outer = opening;
  const made: (() => void)[] = [];
  const stops: (() => void)[] = [];
  opening = made;
  try {
    const parts = open(args);
    opening = outer;
    for (const part of parts) {
      const watch = part.watch;
      if (watch === null) continue;
      const kind = part.events ? "event" : "state";
      stops.push(watch((json, echo) => sendValue(kind, id, part.name, json, echo)));
    }
    stops.push(...made);
    serveModel(id, name, parts, stops);
  } catch (error) {
    opening = outer;
    for (const stop of stops) stop();
    for (const stop of made) stop();
    throw error;
  }
}

/** @internal The forwarders tscore build writes for native() call this: a call the app answers. */
export function nativeCall(name: string, method: string, args: string): Promise<string> {
  return ask(JSON.stringify({ op: "native", name, method, args }));
}

/** @internal A notice the app needn't answer. */
export function nativeNotice(name: string, method: string, args: string): void {
  post(JSON.stringify({ op: "native", id: 0, name, method, args }));
}

/** @internal A stream the app keeps feeding until it ends it or the core stops it. A failure ends it, with a warning in the log. */
export function nativeStream<T>(
  name: string,
  method: string,
  args: string,
  read: (json: string) => T,
): Stream<T> {
  const stream = new Stream<T>();
  const id = open(
    JSON.stringify({ op: "native", name, method, args, stream: true }),
    (ok, value, more) => {
      try {
        if (!ok) log("warn", `${name}.${method} failed: ${value}`);
        else if (value !== "") stream.push(read(value));
      } finally {
        if (!more) stream.end();
      }
    },
  );
  stream.start(() => post(JSON.stringify({ op: "native.stop", target: id })));
  return stream;
}
