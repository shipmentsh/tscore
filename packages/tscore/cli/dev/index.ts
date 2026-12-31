// tscore dev: runs the core in Node for the debug apps, and on every save starts it again there, checks it, runs its tests
// in Vitest and compiles it. With --native, saves reload a compiled core instead.
import { loadProject } from "../build/project.ts";
import { fail } from "../errors.ts";
import { appNames, type AppKind, type Apps, type Choices } from "./apps/open.ts";
import { nativeRound, type ReloadTarget } from "./native-round.ts";
import { nodeRound } from "./node-round.ts";
import { onSaves } from "./saves.ts";
import { startCores, type Cores } from "./start-cores.ts";

export async function startDev(
  from: string,
  entry: string | undefined,
  native: ReloadTarget | undefined,
  open: AppKind[],
  choices: Choices & { inspect?: boolean | undefined; both?: boolean | undefined } = {},
): Promise<void> {
  const project = loadProject(from, entry);
  const cores = native ? undefined : startCores(project, choices);
  if (cores) keys(cores, open, choices.both === true);
  const round = cores ? nodeRound(cores) : nativeRound(native!);
  await onSaves(
    project,
    () => loadProject(from, entry),
    round,
    () => cores?.saved(),
  );
}

/** Opens the apps the command names, then each one whose key is pressed. */
function keys(cores: Cores, open: AppKind[], both: boolean) {
  const { apps } = cores;
  const { stdin } = process;
  for (const kind of open)
    if (apps.kinds.includes(kind)) apps.open(kind);
    else fail(`there's no app here to open on ${appNames[kind]}`, "app");
  const pair = pairOf(apps);
  if (both) {
    if (!pair)
      fail(
        "--both opens an iPhone or Mac app beside an Android app, and this project doesn't have both",
        "app",
      );
    openBoth(cores, pair);
  }
  if (!stdin.isTTY || apps.kinds.length === 0) return;
  const choices = apps.kinds.map((kind) => `${kind[0]} for ${appNames[kind]}`);
  if (pair) choices.push(`b for both, on one core`);
  console.log(`Press ${choices.join(", ")}, or q to stop`);
  function pressed(key: string) {
    if (key === "q" || key === "\u0003") process.exit(0);
    if (key === "b" && pair) return openBoth(cores, pair);
    const kind = apps.kinds.find((each) => each[0] === key);
    if (kind) apps.open(kind);
  }
  stdin.setRawMode(true);
  stdin.setEncoding("utf8").on("data", pressed);
}

/** The iPhone app, or else the Mac app, to open beside the Android app. */
function pairOf(apps: Apps): [AppKind, "android"] | undefined {
  if (!apps.kinds.includes("android")) return undefined;
  const first =
    apps.kinds.find((kind) => kind === "ios") ?? apps.kinds.find((kind) => kind === "mac");
  return first && [first, "android"];
}

/** Opens both apps, the Android one sharing the other's core and following its screens. */
function openBoth(cores: Cores, [first, android]: [AppKind, "android"]) {
  cores.post({ type: "sync" });
  console.log(`Opening ${appNames[first]} and ${appNames[android]} on one core`);
  cores.apps.open(first);
  cores.apps.open(android);
}
