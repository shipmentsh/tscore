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
  local.properties target/ bin/ obj/`.split(/\s+/);

const edit = (file: string, change: (text: string) => string) =>
  fs.writeFileSync(file, change(fs.readFileSync(file, "utf8")));

/** The Apple app's target runs on just the picked devices. */
const setAppleDevices = ({ dir, pascal }: App, picks: Platform[]) => {
  const pbxproj = path.join(dir, "apple", `${pascal}.xcodeproj`, "project.pbxproj");
  if (fs.existsSync(pbxproj)) edit(pbxproj, (text) => withAppleDevices(text, picks));
};

/** The app's name, and tscore from npm. */
const setPackage = ({ dir, folder }: App) =>
  edit(path.join(dir, "package.json"), (text) => {
    const app = JSON.parse(text);
    app.name = folder;
    app.dependencies.tscore = `npm:@appfoundation/tscore@^${tscore.version}`;
    return `${JSON.stringify(app, null, 2)}\n`;
  });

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
