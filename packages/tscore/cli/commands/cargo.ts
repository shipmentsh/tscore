import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import type { Values } from "../args.ts";
import { writeApi } from "../build/apis.ts";
import { buildAppCore, standsIn } from "../build/app-core.ts";
import { loadProject, sourcesOf } from "../build/project.ts";
import { reloadFolder } from "../dev/reach.ts";
import { fail } from "../errors.ts";
import { checked } from "./checked.ts";

/** tscore cargo: what a build.rs runs: the Rust API into OUT_DIR, the core for linux, and the cargo: lines that link it. */
export async function cargo(values: Values, [entry]: string[]) {
  const dev = process.env.PROFILE !== "release";
  const project = loadProject(process.cwd(), entry);
  const surface = checked(project, standsIn(project, "linux", dev));
  const rustDir =
    values.rust ??
    process.env.OUT_DIR ??
    fail("tscore cargo runs in a build.rs, where cargo sets OUT_DIR", "usage");
  writeApi(project, surface, "rust", rustDir, dev);
  const archive = await buildAppCore(project, surface, "linux", dev);
  console.log(`cargo:rustc-link-search=native=${dirname(archive)}`);
  console.log(`cargo:rustc-link-lib=static=${basename(archive).replace(/^lib|\.a$/g, "")}`);
  console.log("cargo:rustc-link-lib=m");
  const sources = sourcesOf(project);
  if (dev) sources.push(devMarker(project));
  for (const file of sources) console.log(`cargo:rerun-if-changed=${file}`);
}

/** The file tscore dev writes as it starts and stops, made when it's not there: cargo takes a file that isn't there as changed. */
function devMarker(project: { root: string }): string {
  const marker = join(reloadFolder(project), "dev");
  mkdirSync(dirname(marker), { recursive: true });
  if (!existsSync(marker)) writeFileSync(marker, "");
  return marker;
}
