import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The starter: beside dist/ in the package, at the root in the repository. */
const packed = fileURLToPath(new URL("../starters/basic", import.meta.url));
const starter = fs.existsSync(packed)
  ? packed
  : fileURLToPath(new URL("../../../starters/basic", import.meta.url));

/** The native apps' folders. The starter has one for each. */
const APPS = ["apple", "android", "windows", "linux", "web"];

/** What builds and editors leave in the starter, which a new app starts without. */
const BUILT = new Set(
  `node_modules .tscore build .build .gradle .kotlin .idea .vs .swiftpm target obj bin Generated
  xcuserdata DerivedData local.properties .DS_Store .next .vinext dist next-env.d.ts`.split(/\s+/),
);

/** Copies the starter into `dir`, with only the apps' folders named in `apps`. */
export const copyStarter = (dir: string, apps: string[]) => {
  const unwanted = (name: string) => APPS.includes(name) && !apps.includes(name);
  const left = (file: string) =>
    BUILT.has(path.basename(file)) ||
    (path.dirname(file) === starter && unwanted(path.basename(file)));
  fs.cpSync(starter, dir, { recursive: true, filter: (file) => !left(file) });
};
