// Where an app's own source is, and its saves.
import { existsSync, globSync, realpathSync, statSync, watch } from "node:fs";
import { dirname, join } from "node:path";

import type { Project } from "../../build/project.ts";
import type { AppKind, Open } from "./open.ts";

/** What an app is built from. */
const source = {
  xcode:
    /\.(swift|[mch]|mm|cpp|hpp|metal|plist|entitlements|xcconfig|xcstrings|strings|stringsdict|pbxproj|storyboard|xib|ttf|otf|png|jpe?g|heic|svg|pdf|mp3|m4a|wav|caf)$|\.(xcassets|xcdatamodeld|icon)[\\/]|[\\/][^\\/]+\.json$/,
  gradle:
    /(^|[\\/])src[\\/].*\.(kt|java|aidl|[ch]|cpp|hpp|xml|json|png|jpe?g|webp|svg|ttf|otf|mp3|m4a|ogg|wav)$|\.gradle(\.kts)?$|\.versions\.toml$|(^|[\\/])(gradle\.properties|google-services\.json)$/,
};

/** What builds and editors write beside it. */
const notSource =
  /(^|[\\/])(Generated|build|DerivedData|xcuserdata|node_modules|\.(build|cxx|git|gradle|idea|kotlin|swiftpm|tscore))([\\/]|$)/;

/** The apps this project has that this system can build. */
export function appsOf(project: Project): AppKind[] {
  const apple = process.platform === "darwin" && xcodeProject(project) !== undefined;
  return [
    ...(apple ? (["ios", "mac"] as const) : []),
    ...(existsSync(join(project.root, "android", "app")) ? (["android"] as const) : []),
  ];
}

export function xcodeProject(project: Project): string | undefined {
  for (const folder of ["apple", "ios", "macos", "."])
    for (const kind of ["xcworkspace", "xcodeproj"]) {
      const found = globSync(`*.${kind}`, { cwd: join(project.root, folder) })[0];
      if (found) return join(project.root, folder, found);
    }
}

/** Notes each save of the app's source in open.saved, and calls changed once they stop. */
export function watchSource(project: Project, open: Open, changed: () => void) {
  const folder = sourceFolder(project, open.kind);
  const builds = source[open.kind === "android" ? "gradle" : "xcode"];
  let timer: ReturnType<typeof setTimeout> | undefined;
  function saved(_: string, name: string | null) {
    if (!name || notSource.test(name) || !builds.test(name)) return;
    open.saved.set(join(folder, name), Date.now());
    clearTimeout(timer);
    timer = setTimeout(changed, 20);
  }
  watch(folder, { recursive: true }, saved);
}

/** Whether a file was written since, or is gone: the watch also tells of earlier writes. */
export function since(path: string, time: number): boolean {
  const file = statSync(path, { throwIfNoEntry: false });
  return !file || Math.max(file.mtimeMs, file.ctimeMs) >= time;
}

/** The files whose saves can be swapped. */
export function sourceFiles(project: Project, kind: AppKind): string[] {
  const folder = sourceFolder(project, kind);
  return globSync(kind === "android" ? "**/src/**/*.{kt,java,xml}" : "**/*.swift", {
    cwd: folder,
    exclude: (file) => notSource.test(file),
  }).map((file) => join(folder, file));
}

/** Where an app's own source is, for tscore dev to watch. */
function sourceFolder(project: Project, kind: AppKind): string {
  return realpathSync(
    kind === "android" ? join(project.root, "android") : dirname(xcodeProject(project)!),
  );
}
