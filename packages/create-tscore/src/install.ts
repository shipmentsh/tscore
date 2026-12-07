import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { log } from "@clack/prompts";

import tscore from "../../tscore/package.json" with { type: "json" };
import type { App } from "./ask.ts";
import { copy } from "./copy.ts";
import { firstSteps, runInstall, runTscore } from "./manager.ts";
import { devKeys } from "./platforms.ts";
import { stop } from "./ui.ts";

/** Where `tscore setup` puts the compiler, once. */
const scriptc = path.join(
  homedir(),
  `.tscore/scriptc-${tscore.dependencies["@scriptc/threads"]}/built`,
);

const webOnly = (picks: string[]) => picks.every((pick) => pick === "web");

export const install = ({ dir, given, picks }: App) => {
  log.step(copy.installing);
  if (!runInstall(dir)) stop(copy.errors.install(given));
  // A web app needs no compiler. Elsewhere the first build would get it, but now it's ready for that build. Where
  // there's no prebuilt one for this system, the next steps say to run tscore setup, which builds it.
  if (webOnly(picks)) return;
  log.step(copy.compiler);
  if (!runTscore(dir, ["setup"], { TSCORE_SCRIPTC_PREBUILT_ONLY: "1" })) log.warn(copy.noCompiler);
};

/** What to type next, for the platforms picked. */
export const nextSteps = ({ dir, pascal, picks }: App, installed: boolean) => {
  const { next } = copy;
  return [
    ...firstSteps(dir, installed),
    !webOnly(picks) && next.dev(devKeys(picks)),
    picks.includes("windows") && next.windows(pascal),
    picks.includes("linux") && next.linux,
    picks.includes("web") && next.web,
    next.test,
    !webOnly(picks) && !fs.existsSync(scriptc) && next.setup,
  ]
    .filter(Boolean)
    .join("\n");
};
