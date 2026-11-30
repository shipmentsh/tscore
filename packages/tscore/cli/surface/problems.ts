import { position, type ts } from "../syntax.ts";

/** A problem at a line of the core, with what to write instead when its source says. */
export type Problem = {
  file: string;
  line: number;
  column: number;
  message: string;
  id: string;
  fix?: string;
};

/** Problems as compilers print them, each fix under its line. */
export function describe(problems: Problem[], severity: "error" | "warning" = "error"): string {
  return problems
    .map(
      (problem) =>
        `${problem.file}:${problem.line}:${problem.column}: ${severity}: ${problem.message}${problem.fix ? `\n  fix: ${problem.fix}` : ""}`,
    )
    .join("\n");
}

export class SurfaceError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(describe(problems));
    this.problems = problems;
  }
}

export function fail(node: ts.Node, id: string, message: string): never {
  throw new SurfaceError([{ ...position(node), message, id }]);
}

/** Reads one part of the surface, so a problem in it doesn't hide the problems in the rest. */
export function collect(problems: Problem[], read: () => void): void {
  try {
    read();
  } catch (error) {
    if (!(error instanceof SurfaceError)) throw error;
    problems.push(...error.problems);
  }
}

/** Problems in the order of their files and lines. */
export const sorted = (problems: Problem[]) =>
  problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
