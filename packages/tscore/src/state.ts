export type Listener = (json: string, echo: number) => void;

/**
 * How to follow something a derived value can depend on, and what stands for it. A function rather than an object:
 * scriptc holds an object typed by an interface or a generic's base untyped, and its class loses its typed calls.
 */
export type Source = (change: () => void) => () => void;

/** The sources read while a derived value computes, so it knows what to follow. */
let reading: Source[] | null = null;

/** Runs compute, and gives what it returned with the sources it read. */
export function tracked<T>(compute: () => T): { value: T; read: Source[] } {
  const outer = reading;
  const read: Source[] = [];
  reading = read;
  try {
    return { value: compute(), read };
  } finally {
    reading = outer;
  }
}

export function encode<T>(value: T): string {
  return value === undefined ? "null" : JSON.stringify(value);
}

/** What State and Derived share: the native side's listeners, and the derived values that follow them. Lists are copied on change, so a notify can walk them as they were. */
export class Watched<T> {
  protected value: T;
  /** @internal The value it was made with, which useValue shows in server rendering and hydration. */
  readonly initial: T;
  /** The value as JSON, or null until a listener needs it. */
  protected json: string | null = null;
  private listeners: Listener[] = [];
  private changes: (() => void)[] = [];

  /**
   * Runs change after each change of the value, until the function it returns is called. For code that runs the
   * core itself, as on the web. One function per value, so React's useSyncExternalStore can keep it.
   */
  readonly subscribe: Source = (change) => {
    this.changes = [...this.changes, change];
    return () => {
      this.changes = this.changes.filter((other) => other !== change);
    };
  };

  constructor(value: T) {
    this.value = value;
    this.initial = value;
  }

  get(): T {
    if (reading !== null) reading.push(this.subscribe);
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

/** A value that changes. Swift gets an @Observable property, updated on the UI thread, and Kotlin a StateFlow. */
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
