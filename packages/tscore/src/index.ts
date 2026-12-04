import { Derived } from "./derived.ts";
import { Events } from "./events.ts";
import { CoreError } from "./host/errors.ts";
import { ask } from "./host/requests.ts";
import { serveBackground, serveSystem, type Calls } from "./host/serve.ts";
import { Input, State } from "./state.ts";

export { Derived } from "./derived.ts";
export { Events, Stream } from "./events.ts";
export { expose } from "./expose.ts";
export { CoreError } from "./host/errors.ts";
export { receive } from "./host/receive.ts";
export { nativeCall, nativeNotice, nativeStream } from "./native-calls.ts";
export { Input, State } from "./state.ts";
export type { CoreFailure } from "./host/errors.ts";
export type { Calls, Part } from "./host/serve.ts";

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
  /** ios, macos, android, windows, linux, web, or node in tests. */
  platform: new State<string>(""),
  /** The app's version, as its store shows it. */
  appVersion: new State<string>(""),
  /** The person's language and region, as a BCP 47 tag such as en-US. */
  locale: new State<string>(""),
  /** The device's time zone, as an IANA name such as Europe/Paris. */
  timeZone: new State<string>(""),
};

serveSystem((news) => {
  if (news.active !== undefined) system.active.set(news.active);
  if (news.online !== undefined) system.online.set(news.online);
  if (news.platform !== undefined) system.platform.set(news.platform);
  if (news.appVersion !== undefined) system.appVersion.set(news.appVersion);
  if (news.locale !== undefined) system.locale.set(news.locale);
  if (news.timeZone !== undefined) system.timeZone.set(news.timeZone);
});

/** Work the app runs in the background (BGTaskScheduler, WorkManager) through runBackground(name, within). */
export function background(name: string, run: () => Promise<void>): void {
  serveBackground(name, run);
}
