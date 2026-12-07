import { BuildError } from "../errors.ts";
import { readSurface, readSurfaceParts } from "../surface/index.ts";
import { SurfaceError, type Problem } from "../surface/problems.ts";
import type { Surface } from "../surface/types.ts";
import { isCallExpression, isIdentifier, isNewExpression, position, ts } from "../syntax.ts";
import type { Project } from "./project.ts";

/**
 * The core's surface, with its eval calls and the surface's problems at their .ts lines. Its type errors are scriptc's to
 * report as it compiles the core, so only commands that don't compile pass types to check them here. When the surface
 * can't be read, the type errors come instead, as they're usually why.
 */
export function check(project: Project, types = false): Surface {
  const problems = [...(types ? typeErrors(project.program) : []), ...evalCalls(project.program)];
  if (problems.length > 0) throw new BuildError(problems);
  try {
    return readSurface(project.program, project.entry);
  } catch (error) {
    const errors = types ? [] : typeErrors(project.program);
    if (errors.length > 0) throw new BuildError(errors);
    if (error instanceof SurfaceError) throw new BuildError(error.problems);
    throw error;
  }
}

/** The app's own type errors. A package's source names things only its staged copy gets, such as process. */
function typeErrors(program: ts.Program): Problem[] {
  const own = ts
    .getPreEmitDiagnostics(program)
    .filter((diagnostic) => !diagnostic.fileName?.includes("/node_modules/"));
  return own.map((diagnostic): Problem => {
    const message = ts.flattenDiagnosticMessageText(diagnostic, "\n");
    const id = `TS${diagnostic.code}`;
    const file =
      diagnostic.fileName === undefined ? undefined : program.getSourceFile(diagnostic.fileName);
    if (!file)
      return { file: diagnostic.fileName ?? "tsconfig.json", line: 1, column: 1, message, id };
    const { line, character } = ts.getLineAndCharacterOfPosition(file, diagnostic.pos);
    return { file: file.fileName, line: line + 1, column: character + 1, message, id };
  });
}

/**
 * eval, Function and new Function in the app's own files: scriptc compiles them to throw EvalError, since a compiled
 * core has no engine to run source. Packages keep them, as zod does to test whether it may generate code.
 */
function evalCalls(program: ts.Program): Problem[] {
  const checker = program.getTypeChecker();
  const problems: Problem[] = [];
  const visit = (node: ts.Node) => {
    if (
      !(isCallExpression(node) || isNewExpression(node)) ||
      !isIdentifier(node.expression) ||
      (node.expression.text !== "eval" && node.expression.text !== "Function")
    )
      return;
    const global = checker
      .getSymbolAtLocation(node.expression)
      ?.declarations.every((declaration) => ts.getSourceFileOfNode(declaration).isDeclarationFile);
    if (global)
      problems.push({
        ...position(node),
        id: "core-eval",
        message: `${node.expression.text} runs source at run time, which a compiled core can't: it throws EvalError`,
        fix: "write the code it would run as a function of the core",
      });
  };
  for (const file of program.getSourceFiles())
    if (!file.isDeclarationFile && !file.fileName.includes("/node_modules/"))
      ts.walkPreorder(file, visit);
  return problems;
}

/** What of the surface reads, for scriptc to compile when the rest has problems. */
export const readablePart = (project: Project): Surface =>
  readSurfaceParts(project.program, project.entry).surface;
