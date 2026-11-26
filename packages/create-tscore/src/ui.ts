import fs from "node:fs";

import { cancel, isCancel, log } from "@clack/prompts";

import { copy } from "./copy.ts";

/** Whether there's someone to ask. Without a terminal, questions take their defaults. */
export const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

export const stop = (message: string): never => {
  log.error(message);
  process.exit(1);
};

/** The answer, or the end when the question was cancelled. */
export const asked = <T>(answer: T): Exclude<T, symbol> => {
  if (isCancel(answer)) {
    cancel(copy.cancelled);
    process.exit(0);
  }
  return answer as Exclude<T, symbol>;
};

/** Whether `dir` is free for a new project: missing, empty, or only a git repository. */
export const isEmpty = (dir: string) =>
  !fs.existsSync(dir) ||
  (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).every((file) => file === ".git"));
