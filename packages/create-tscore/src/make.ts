import fs from "node:fs";
import path from "node:path";

import tscore from "../../tscore/package.json" with { type: "json" };
import type { App } from "./ask.ts";
import { folderOf, withAppleDevices } from "./platforms.ts";
import type { Platform } from "./platforms.ts";
import { rename } from "./rename.ts";
import { copyStarter } from "./starter.ts";

/** What builds make, which git leaves out. */
const IGNORED =
  `node_modules/ .tscore/ .env* .DS_Store Generated/ xcuserdata/ build/ .gradle/ .kotlin/
  local.properties target/ bin/ obj/ .next/ .vinext/ dist/ next-env.d.ts`.split(/\s+/);

const edit = (file: string, change: (text: string) => string) =>
  fs.writeFileSync(file, change(fs.readFileSync(file, "utf8")));

/** The Apple app's target runs on just the picked devices. */
const setAppleDevices = ({ dir, pascal }: App, picks: Platform[]) => {
  const pbxproj = path.join(dir, "apple", `${pascal}.xcodeproj`, "project.pbxproj");
  if (fs.existsSync(pbxproj)) edit(pbxproj, (text) => withAppleDevices(text, picks));
};

const fromNpm = `npm:@shipmentsh/tscore@^${tscore.version}`;

const editPackage = (file: string, change: (pkg: Record<string, any>) => void) =>
  edit(file, (text) => {
    const pkg = JSON.parse(text);
    change(pkg);
    // In the order the app's formatter sorts package.json, so a new app passes its own check.
    const sorted = Object.fromEntries(Object.entries(pkg).sort(([a], [b]) => rank(a) - rank(b)));
    return `${JSON.stringify(sorted, null, 2)}\n`;
  });

const order = [
  "name",
  "version",
  "private",
  "workspaces",
  "type",
  "scripts",
  "dependencies",
  "devDependencies",
  "overrides",
  "engines",
];
const rank = (key: string) => order.indexOf(key) >>> 0;

/** The app's name and tscore from npm. A web app is a workspace, so one install sets up both. */
const setPackage = ({ dir, folder, picks }: App) => {
  const web = picks.includes("web");
  let vite: string | undefined;
  if (web)
    editPackage(path.join(dir, "web", "package.json"), (pkg) => {
      pkg.name = `${folder}-web`;
      pkg.dependencies.tscore = fromNpm;
      vite = pkg.devDependencies.vite;
    });
  editPackage(path.join(dir, "package.json"), (pkg) => {
    pkg.name = folder;
    pkg.dependencies.tscore = fromNpm;
    if (!web) return;
    pkg.workspaces = ["web"];
    // vinext runs on Vite+'s own Vite, and overrides only count at the root.
    pkg.overrides = { vite };
  });
  // pnpm reads its workspaces from its own file.
  if (web) fs.writeFileSync(path.join(dir, "pnpm-workspace.yaml"), "packages:\n  - web\n");
};

/** npm leaves .gitignore files out of packages, so it's written here. */
const writeGitignore = ({ dir }: App) =>
  fs.writeFileSync(path.join(dir, ".gitignore"), `${IGNORED.join("\n")}\n`);

/** Makes the app from the starter, with the picked platforms' apps, renamed from hello. */
export const makeApp = (app: App) => {
  const { dir, picks } = app;
  const apps = [...new Set(picks.map(folderOf))];
  copyStarter(dir, apps);
  rename(dir, apps, app);
  setAppleDevices(app, picks);
  setPackage(app);
  writeGitignore(app);
};
