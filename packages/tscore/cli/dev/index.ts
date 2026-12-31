// tscore dev: runs the core in Node for the debug apps, and on every save starts it again there, checks it, runs its tests
// in Vitest and compiles it. With --native, saves reload a compiled core instead.
import { loadProject } from "../build/project.ts";
import { fail } from "../errors.ts";
import { appNames, type AppKind, type Apps, type Choices } from "./apps/open.ts";
import { nativeRound, type ReloadTarget } from "./native-round.ts";
import { nodeRound } from "./node-round.ts";
import { onSaves } from "./saves.ts";
import { startCores } from "./start-cores.ts";

export async function startDev(
  from: string,
  entry: string | undefined,
  native: ReloadTarget | undefined,
  open: AppKind[],
  choices: Choices & { inspect?: boolean | undefined } = {},
): Promise<void> {
  const project = loadProject(from, entry);
  const cores = native ? undefined : startCores(project, choices);
  if (cores) keys(cores.apps, open);
  const round = cores ? nodeRound(cores) : nativeRound(native!);
  await onSaves(
    project,
    () => loadProject(from, entry),
    round,
    () => cores?.saved(),
  );
}

/** Opens the apps the command names, then each one whose key is pressed. */
function keys(apps: Apps, open: AppKind[]) {
  const { stdin } = process;
  for (const kind of open)
    if (apps.kinds.includes(kind)) apps.open(kind);
    else fail(`there's no app here to open on ${appNames[kind]}`, "app");
  if (!stdin.isTTY || apps.kinds.length === 0) return;
  const choices = apps.kinds.map((kind) => `${kind[0]} for ${appNames[kind]}`);
  console.log(`Press ${choices.join(", ")}, or q to stop`);
  function pressed(key: string) {
    if (key === "q" || key === "\u0003") process.exit(0);
    const kind = apps.kinds.find((each) => each[0] === key);
    if (kind) apps.open(kind);
  }
  stdin.setRawMode(true);
  stdin.setEncoding("utf8").on("data", pressed);
}
