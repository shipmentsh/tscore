// How tscore dev, the debug apps and tscore state and call find each other: a folder of the project's, and ports the
// core's name gives.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Where tscore dev and the debug apps find each other. */
export const reloadFolder = (project: { root: string }) => join(project.root, ".tscore", "reload");

/** The tscore dev running the core for this project's apps, which says so in .tscore/reload/dev until it stops. */
export function runningDev(project: { root: string }): { port: number; pid: number } | undefined {
  try {
    const text = readFileSync(join(reloadFolder(project), "dev"), "utf8");
    const [port, pid] = text.split(" ").map(Number) as [number, number];
    process.kill(pid, 0);
    return { port, pid };
  } catch {}
}

/** The loopback port where tscore dev listens for apps that can't read its folder. */
export const devPort = (name: string) => 45000 + (hash(name) % 2000);

/** The port a debug app's core answers tscore state and tscore call on. */
export const controlPort = (name: string) => 47000 + (hash(name) % 2000);

/** FNV-1a, as every host computes it. */
function hash(name: string): number {
  let value = 2166136261;
  for (const byte of new TextEncoder().encode(name))
    value = Math.imul(value ^ byte, 16777619) >>> 0;
  return value;
}
