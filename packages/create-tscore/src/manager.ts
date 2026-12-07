import { spawnSync } from "node:child_process";
import path from "node:path";

/** The package manager this was run with, from what it tells the scripts it runs. */
export const manager =
  /^(npm|pnpm|yarn|bun)\//.exec(process.env.npm_config_user_agent ?? "")?.[1] ?? "npm";

/** Runs the install in `dir`, and says whether it worked. */
export const runInstall = (dir: string) =>
  spawnSync(manager, ["install"], {
    cwd: dir,
    stdio: "inherit",
    // Windows finds npm only through a shell.
    shell: process.platform === "win32",
  }).status === 0;

/** Runs the app's own tscore command in `dir`, quietly, and says whether it worked. */
export const runTscore = (dir: string, args: string[], env: Record<string, string>) => {
  const [command, ...before] = runs.split(" ");
  return (
    spawnSync(command!, [...before, "tscore", ...args], {
      cwd: dir,
      stdio: "ignore",
      env: { ...process.env, ...env },
      shell: process.platform === "win32",
    }).status === 0
  );
};

/** The first commands to type: into the folder, unless it's this one, and the install if it was left out. */
export const firstSteps = (dir: string, installed: boolean) => {
  const near = path.relative(process.cwd(), dir);
  const to = near.length <= dir.length ? near : dir;
  return [
    to && `cd ${/[\s"'$&()]/.test(to) ? `"${to}"` : to}`,
    installed ? "" : `${manager} install`,
  ].filter(Boolean);
};

/** How this package manager runs a package's command. */
export const runs = { npm: "npx", pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" }[manager] ?? "npx";

/** How this package manager runs a script. `run` keeps it from the tool's own commands, such as `bun build`, `bun test`
 * and `yarn check`; npm, pnpm and yarn run `test` without it. */
export const script = (name: string) =>
  name === "test" && manager !== "bun" ? `${manager} test` : `${manager} run ${name}`;
