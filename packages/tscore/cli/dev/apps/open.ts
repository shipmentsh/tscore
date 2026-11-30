import type { Project } from "../../build/project.ts";
import type { App, ToCores } from "../cores/messages.ts";
import type { SwiftFile } from "../swift/file.ts";
import type { AndroidApp } from "./android/gradle.ts";

export type AppKind = "ios" | "mac" | "android";

/** What of an app to build: an Xcode scheme, and an Android variant. Without one, the first that fits. */
export type Choices = { scheme?: string | undefined; variant?: string | undefined };

export const appNames: Record<AppKind, string> = {
  ios: "the iPhone simulator",
  mac: "the Mac",
  android: "Android",
};

export type Apps = {
  /** The apps this project has that this system can build. */
  kinds: AppKind[];
  open(kind: AppKind): void;
  /** Builds an app again, if tscore dev opened it, and says whether it did. */
  outdated(app: App, changed: string[]): boolean;
  /** A library that didn't load. */
  swapFailed(app: App): void;
};

/** An app tscore dev opened. */
export type Open = {
  kind: AppKind;
  /** The Swift files it was built from, to see what a save changed. */
  files: Map<string, SwiftFile>;
  /** Where its patches go, when its views can be swapped. */
  swap: { folder: string; resources: string } | undefined;
  /** The Android app, once it's been built. */
  android: AndroidApp | undefined;
  /** The Gradle that swaps what's saved, and when the first save it hasn't swapped was. */
  gradle: { stop(): Promise<void> } | undefined;
  swapping: number | undefined;
  /** Files saved since it was last built or swapped. */
  saved: Map<string, number>;
  /** When the last build started reading its source. */
  builtFrom: number;
  /** What each file said when it was last looked at. */
  texts: Map<string, string>;
  /** Whether it's to be built whatever was saved, now or, when that failed, at the next save. */
  asked: boolean;
  behind: boolean;
  busy: boolean;
  patches: number;
};

/** What the apps' work goes on: the project, what of it to build, the way to the cores, and building an app again. */
export type Context = {
  project: Project;
  choices: Choices;
  post: (message: Extract<ToCores, { type: "swap" | "built" }>) => void;
  rebuild: (open: Open) => void;
};

/** An app about to be built for the first time. */
export const opening = (kind: AppKind): Open => ({
  kind,
  files: new Map(),
  swap: undefined,
  android: undefined,
  gradle: undefined,
  swapping: undefined,
  saved: new Map(),
  builtFrom: 0,
  texts: new Map(),
  asked: true,
  behind: false,
  busy: false,
  patches: 0,
});
