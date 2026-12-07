import { CoreError } from "./host/errors.ts";
import { log } from "./host/send.ts";
import { encode, schedule, tracked, Watched, type Source } from "./state.ts";

/** How to stop the derived values made while a screen model opens, so closing it stops them. */
let opening: (() => void)[] | null = null;

/** Runs open, and gives what it returned with how to stop the derived values it made. If it fails, they stop. */
export function whileOpening<T>(open: () => T): { value: T; made: (() => void)[] } {
  const outer = opening;
  const made: (() => void)[] = [];
  opening = made;
  try {
    const value = open();
    opening = outer;
    return { value, made };
  } catch (error) {
    opening = outer;
    for (const stop of made) stop();
    throw error;
  }
}

/** Runs stop when the screen model that's opening is released, such as to end a watch it started. */
export function onCleanup(stop: () => void): void {
  if (opening === null)
    throw new CoreError(
      "invalid",
      "onCleanup runs while a screen model opens, to stop with its screen",
    );
  opening.push(stop);
}

/** A value computed from others. It follows every state, input and derived it read last time, and changes when they do. */
export class Derived<T> extends Watched<T> {
  private compute: () => T;
  private sources: Source[] = [];
  private stops: (() => void)[] = [];
  private stopped = false;
  private dirty = false;
  private readonly onChange = () => {
    if (this.stopped || this.dirty) return;
    this.dirty = true;
    schedule(this.depth, this.pull);
  };

  constructor(compute: () => T) {
    const first = tracked(compute);
    super(first.value);
    this.compute = compute;
    this.json = encode(first.value);
    this.depth = first.depth;
    this.pull = () => this.refresh();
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
    if (this.stopped || !this.dirty) return;
    this.dirty = false;
    let next: { value: T; read: Source[]; depth: number };
    try {
      next = tracked(this.compute);
    } catch (error) {
      log("error", `a derived value failed, so it keeps its last value: ${String(error)}`);
      return;
    }
    if (next.depth > 10000) {
      log("error", "derived values read each other in a cycle, so one keeps its last value");
      return;
    }
    this.depth = next.depth;
    this.follow(next.read);
    const json = encode(next.value);
    if (json === this.json) return;
    this.value = next.value;
    this.json = json;
    this.notify(0, true);
  }
}
