import { describe, type Problem } from "./surface/problems.ts";

/** Problems at lines of the core: the checker's, the surface's and scriptc's. */
export class BuildError extends Error {
  readonly problems: Problem[];
  readonly warnings: Problem[];
  constructor(problems: Problem[], warnings: Problem[] = []) {
    super(
      [describe(warnings, "warning"), describe(problems)].filter((text) => text !== "").join("\n"),
    );
    this.problems = problems;
    this.warnings = warnings;
  }
}

/** A failure outside the core's lines: a bad flag, a missing tool, a link step. id names it in --json output. */
export class ToolError extends Error {
  readonly id: string;
  constructor(message: string, id: string) {
    super(message);
    this.id = id;
  }
}

export function fail(message: string, id = "build"): never {
  throw new ToolError(message, id);
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
