import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { write } from "../files.ts";
import type { Project } from "./project.ts";
import { runtimePacks, runtimes, scriptcHome } from "./scriptc.ts";
import type { Target } from "./targets.ts";

/** The licenses an app that ships this core must include: tscore's, scriptc's, and those of the runtime code it links. */
export function writeAcknowledgements(project: Project, dir: string, target: Target) {
  const licenses = runtimeLicenses(target);
  // A prebuilt scriptc has no source tree; its native compiler carries the same license.
  const scriptc = ["src", "native"].map((dir) => join(scriptcHome(), dir, "LICENSE")).find(existsSync)!;
  const parts = [
    `${project.name} core: built with tscore (Apache-2.0) and scriptc (Apache-2.0).`,
    `scriptc\n\n${readFileSync(scriptc, "utf8")}`,
  ];
  const files = licenses ? readdirSync(licenses).filter((name) => name.endsWith(".txt")) : [];
  for (const file of files.sort())
    parts.push(`${basename(file, ".txt")}\n\n${readFileSync(join(licenses!, file), "utf8")}`);
  write(join(dir, "ACKNOWLEDGEMENTS.txt"), `${parts.join(`\n\n${"-".repeat(72)}\n\n`)}\n`);
}

/** The licenses folder of the target's runtime pack, else of any pack setup built. */
function runtimeLicenses(target: Target): string | undefined {
  const packages = runtimePacks();
  const others = existsSync(packages)
    ? readdirSync(packages).filter((name) => name.startsWith("runtime-"))
    : [];
  return [`runtime-${runtimes[target]}`, ...others]
    .map((name) => join(packages, name, "artifacts", "licenses"))
    .find((folder) => existsSync(folder));
}
