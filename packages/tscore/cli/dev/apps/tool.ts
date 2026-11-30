import { basename } from "node:path";

import { fail } from "../../errors.ts";
import { run } from "../../tools.ts";

/** Runs a tool the app's build needs. Returns what it wrote, or fails with its words. */
export async function tool(command: string[]): Promise<string> {
  const { code, output, stdout } = await run(command);
  if (code !== 0) fail(`${basename(command[0]!)} ${command[1]} failed:\n${output}`, "app");
  return stdout;
}

/** The first errors: the rest often come from those. */
export function firstOf(errors: string[]): string {
  const more = errors.length - 10;
  return [...errors.slice(0, 10), ...(more > 0 ? [`and ${more} more errors`] : [])].join("\n");
}
