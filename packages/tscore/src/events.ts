import { encode, type Listener } from "./state.ts";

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
  private done = false;

  on(listener: (value: T) => void): () => void {
    this.listeners = [...this.listeners, listener];
    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener);
    };
  }

  /** Called once the app ends the stream, or after stop(). */
  onEnd(listener: () => void): void {
    if (this.done) listener();
    else this.ended.push(listener);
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
    this.done = false;
  }

  /** @internal */
  push(value: T): void {
    if (this.closer === null) return;
    for (const listener of this.listeners) listener(value);
  }

  /** @internal */
  end(): void {
    this.closer = null;
    this.done = true;
    const ended = this.ended;
    this.ended = [];
    for (const listener of ended) listener();
  }
}
