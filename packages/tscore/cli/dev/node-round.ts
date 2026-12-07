import { apiParts } from "../build/api-digest.ts";
import { check } from "../build/check.ts";
import { checkCompiles } from "../build/core.ts";
import { ensureScriptc } from "../build/scriptc.ts";
import { describe, type Problem } from "../surface/problems.ts";
import type { Surface } from "../surface/types.ts";
import type { Round } from "./saves.ts";
import { writeDevStage } from "./stage.ts";
import type { Cores } from "./start-cores.ts";
import { runTests } from "./tests.ts";

/**
 * A save with the core in Node. The apps reload from the save's own bundle, made with the last check's entry, so they wait
 * for neither this check nor its tests; a save that changes the entry bundles once more.
 */
export function nodeRound(cores: Cores): Round {
  let compiling = Promise.resolve();
  let saves = 0;
  let told = false;
  let warned = "";
  let bundled = false;
  return async (project, started) => {
    let surface: Surface;
    try {
      surface = check(project, true);
    } catch (error) {
      cores.checked(false);
      throw error;
    }
    if (writeDevStage(project, surface) || !bundled) cores.bundle(started);
    bundled = true;
    cores.checked(true);
    cores.post({
      type: "api",
      parts: apiParts(surface),
      budgets: budgetsOf(surface),
      ports: localPorts(surface.grants.map((grant) => grant.text)),
    });
    await runTests(project, surface);
    if (
      !(await ensureScriptc().then(
        () => true,
        () => false,
      ))
    ) {
      if (!told)
        console.log("Not checked as native code: tscore setup gets the compiler that does it.");
      told = true;
      return;
    }
    // What scriptc refuses shows here, some seconds after the save, and holds nothing up. Saves during a compile wait,
    // and only the last of them compiles next.
    const mine = ++saves;
    const after = compiling
      .then(async () => {
        if (mine !== saves) return;
        const text = shownWarnings(await checkCompiles(project, surface));
        if (text !== "" && text !== warned) console.error(text);
        warned = text;
      })
      .catch((error: Error) => console.error(`As native code: ${error.message}`));
    compiling = after;
    return { after };
  };
}

const budgetsOf = (surface: Surface) =>
  Object.fromEntries(
    surface.functions.flatMap((fn) => (fn.budget === null ? [] : [[fn.name, fn.budget]])),
  );

/** The warnings in the app's own files, and how many more its packages have. */
function shownWarnings(warnings: Problem[]): string {
  const own = warnings.filter((problem) => !problem.file.includes("/node_modules/"));
  const others = warnings.length - own.length;
  return [
    ...(own.length > 0 ? [describe(own, "warning")] : []),
    ...(others > 0
      ? [`${others} warning${others > 1 ? "s" : ""} in packages: tscore check lists them`]
      : []),
  ].join("\n");
}

/** The ports on this computer the core's grants reach, which a plugged-in phone may then reach too. */
function localPorts(grants: string[]): number[] {
  const ports: number[] = [];
  for (const grant of grants) {
    try {
      const url = new URL(grant.slice(grant.indexOf(" ") + 1));
      if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") continue;
      ports.push(
        Number(url.port || (url.protocol === "https:" || url.protocol === "wss:" ? 443 : 80)),
      );
    } catch {}
  }
  return ports;
}
