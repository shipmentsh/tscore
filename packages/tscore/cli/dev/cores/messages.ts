// What tscore dev's main thread, its cores' thread, each core and tscore state and call say to each other.

/** What tscore dev starts the cores' thread with. */
export type CoresStart = {
  /** The app's root, as its generated code names it. */
  root: string;
  port: number;
  /** tscore's src/. */
  source: string;
  /** The app's own rolldown, as a URL. */
  rolldown: string;
  /** The names tscore/web gives. */
  webNames: string[];
  /** Whether each core opens Node's debugger. */
  inspect: boolean;
};

export type ToCores =
  | { type: "bundle"; id: number; started: number }
  | {
      type: "api";
      parts: Record<string, string>;
      budgets: Record<string, number>;
      ports: number[];
    }
  /** What to swap in this app, now or when it connects again. One with `all` has what every swap before it had. */
  | { type: "swap"; into: string; line: string; all: boolean; started: number }
  /** This app was built again, so what it was swapping is in it. */
  | { type: "built"; into: string }
  /** From now on an Android app shares the iPhone or Mac app's core. */
  | { type: "sync" };

export type FromCores =
  | { type: "listening"; port: number }
  | { type: "bundled" }
  /** The bundle couldn't be made, or its core couldn't start. The check may say why better. */
  | { type: "failed"; id: number; message: string }
  | { type: "connected"; app: App }
  | { type: "gone"; app: App }
  | { type: "outdated"; app: App; changed: string[] }
  /** A core's process started or ended. */
  | { type: "process"; pid: number; running: boolean }
  | { type: "swapFailed"; app: App };

/** A running debug app: what its first line says. */
export type App = {
  id: string;
  /** Its reload folder, which is its project's. */
  folder: string;
  api: Record<string, string>;
  platform: string;
  device: string;
  /** Where a Swift app's own files are. */
  resources?: string;
  /** An Android app's package. */
  app?: string;
};

/** The first message to a core's thread. */
export type CoreStart = { bundle: string; budgets: Record<string, number> };
/** To a core's process: open Node's debugger on this port. */
export type CoreInspect = { inspect: number };
export type CoreOutput =
  | { lines: string[]; handled: number }
  | { ready: true }
  | { failed: string };

/** What tscore state and tscore call send: a call for the core of the app that connected last, on Android or not. */
export type Ask = { call: string; args: string; model: number; android: boolean; token: string };
/** The answer to a call, from tscore dev or the app. */
export type Reply = { ok: boolean; value?: string; code?: string; message?: string };
