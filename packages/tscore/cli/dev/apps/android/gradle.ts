import { spawn } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Project } from "../../../build/project.ts";
import { fail } from "../../../errors.ts";
import { run, spawnable } from "../../../tools.ts";
import { firstOf } from "../tool.ts";

export type AndroidApp = {
  id: string;
  variant: string;
  /** Whether its functions can be swapped: its own module uses the tscore plugin. */
  swaps: boolean;
};

/** A variant as its tasks name it. */
const named = (variant: string) => variant[0]!.toUpperCase() + variant.slice(1);

const gradleIn = (project: Project) => {
  const folder = join(project.root, "android");
  return { folder, gradle: join(folder, process.platform === "win32" ? "gradlew.bat" : "gradlew") };
};

/** Builds and installs the chosen variant, else debug, else the first flavor's debug, with swaps when its module has them. */
export async function buildAndroid(
  project: Project,
  chosen: string | undefined,
): Promise<AndroidApp> {
  const { folder, gradle } = gradleIn(project);
  let variant = chosen ?? "debug";
  let swaps = true;
  const build = () => {
    const tasks = ["install", ...(swaps ? ["tscoreBuilt"] : [])];
    return run(
      [gradle, "-q", "-Ptscore.swap=true", ...tasks.map((task) => `:app:${task}${named(variant)}`)],
      { cwd: folder },
    );
  };
  let { code, output } = await build();
  const flavor = /task 'installDebug' .*?'install(\w+Debug)'/s.exec(output)?.[1];
  if (code !== 0 && !chosen && flavor) {
    variant = flavor[0]!.toLowerCase() + flavor.slice(1);
    console.log(`Building ${variant}: --variant builds another`);
    ({ code, output } = await build());
  }
  if (code !== 0 && /task 'tscoreBuilt\w+' not found/.test(output)) {
    swaps = false;
    ({ code, output } = await build());
  }
  if (code !== 0) fail(gradleErrors(output) || output, "app");
  for (const file of globSync("app/build/outputs/apk/**/output-metadata.json", { cwd: folder })) {
    const made = JSON.parse(readFileSync(join(folder, file), "utf8")) as {
      applicationId: string;
      variantName: string;
    };
    if (made.variantName === variant) return { id: made.applicationId, variant, swaps };
  }
  return fail(`Gradle made no ${variant} app in ${join(folder, "app", "build")}`, "app");
}

/** Keeps Gradle running, and says each time it has swapped what was saved, or what stopped it. */
export function watchGradle(project: Project, variant: string, made: (errors: string) => void) {
  const { folder, gradle } = gradleIn(project);
  const args = [
    "-q",
    "--continuous",
    "-Dorg.gradle.continuous.quietperiod=10",
    "-Ptscore.swap=watch",
    `:app:tscoreSwap${named(variant)}`,
  ];
  // Gradle doesn't end with what started it, so the shell ends it once this process is gone.
  const windows = spawnable([gradle, ...args]);
  const child =
    process.platform === "win32"
      ? spawn(windows.file, windows.args, { cwd: folder, windowsVerbatimArguments: true })
      : spawn("sh", ["-c", '"$@" & cat > /dev/null; kill $!; wait', "sh", gradle, ...args], {
          cwd: folder,
        });
  const ended = new Promise<void>((resolve) => child.on("close", () => resolve()));
  child.on("error", () => {});
  let output = "";
  let first = true;
  const read = (data: Buffer) => {
    output += data.toString();
    if (!output.includes("Waiting for changes to input files")) return;
    const errors = gradleErrors(output);
    if (!first) made(errors);
    first = false;
    output = "";
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  return {
    stop() {
      // Gradle's java process is a child of cmd.exe, so the whole tree goes.
      if (process.platform === "win32" && child.pid !== undefined)
        spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)]).on("error", () => {});
      child.stdin.end();
      return ended;
    },
  };
}

function gradleErrors(output: string): string {
  if (!output.includes("FAILURE: ")) return "";
  const errors = output.split("\n").filter((line) => /^(e: |ERROR: |\S.*: error: )/.test(line));
  return firstOf(errors) || output;
}
