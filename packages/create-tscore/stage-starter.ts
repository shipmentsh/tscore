// Copies the basic starter's tracked files into starters/ for npm pack, or into the folder given, without its builds
// and installs.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const into = resolve(process.argv[2] ?? join(import.meta.dirname, "starters"));
const files = execFileSync("git", ["ls-files", "starters/basic"], { cwd: root, encoding: "utf8" });
rmSync(into, { recursive: true, force: true });
for (const file of files.split("\n").filter(Boolean)) {
  const to = join(into, file.slice("starters/".length));
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(root, file), to);
}
