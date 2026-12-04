import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What a debug build wants with each tscore state and tscore call: made once per project, in a file only its owner reads. */
export function controlToken(project: { root: string }): string {
  const folder = join(project.root, ".tscore");
  const file = join(folder, "control-token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(folder, { recursive: true });
  const token = randomBytes(24).toString("hex");
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}
