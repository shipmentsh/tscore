import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { log } from "@clack/prompts";

import tscore from "../../tscore/package.json" with { type: "json" };
import type { App } from "./ask.ts";
import { copy } from "./copy.ts";
import { firstSteps, runInstall } from "./manager.ts";
import { devKeys } from "./platforms.ts";
import { stop } from "./ui.ts";

/** Where `tscore setup` puts the compiler, once. */
const scriptc = path.join(
  homedir(),
  `.tscore/scriptc-${tscore.dependencies["@scriptc/threads"]}/built`,
);

export const install = (dir: string, folder: string) => {
  log.step(copy.installing);
  if (!runInstall(dir)) stop(copy.errors.install(folder));
};

/** What to type next, for the platforms picked. */
export const nextSteps = ({ dir, pascal, picks }: App, installed: boolean) => {
  const { next } = copy;
  return [
    ...firstSteps(dir, installed),
    next.dev(devKeys(picks)),
    picks.includes("windows") && next.windows(pascal),
    picks.includes("linux") && next.linux,
    picks.includes("web") && next.web,
    next.test,
    !fs.existsSync(scriptc) && next.setup,
  ]
    .filter(Boolean)
    .join("\n");
};
