import {
  isAsExpression,
  isIdentifier,
  isNumericLiteral,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isVariableDeclaration,
  type ts,
} from "../syntax.ts";
import { fail, type Problem } from "./problems.ts";
import type { Fn } from "./types.ts";

/** Turn budgets in ms per function, up to 10 s: export const budgets = { importBackup: 1000 }. */
export function readBudgets(declaration: ts.Node): Map<string, number> {
  const value = isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  const object = isAsExpression(value) ? value.expression : value;
  if (!isObjectLiteralExpression(object))
    return fail(
      declaration,
      "budget-shape",
      "budgets is an object of function names and ms, like { importBackup: 1000 }",
    );
  const budgets = new Map<string, number>();
  for (const property of object.properties.nodes) {
    if (
      !isPropertyAssignment(property) ||
      !isIdentifier(property.name) ||
      !isNumericLiteral(property.initializer)
    )
      return fail(property, "budget-shape", "write each budget as name: ms");
    const ms = Number(property.initializer.text);
    if (ms > 10000)
      fail(
        property.initializer,
        "budget-ceiling",
        "a turn budget is at most 10000 ms; split longer work with scheduler.yield()",
      );
    budgets.set(property.name.text, ms);
  }
  return budgets;
}

/** Gives each budget to its function. A budget for no exported function is a problem at the entry's first line. */
export function applyBudgets(
  budgets: Map<string, number>,
  functions: Fn[],
  entry: string,
): Problem[] {
  const problems: Problem[] = [];
  for (const [name, ms] of budgets) {
    const fn = functions.find((candidate) => candidate.name === name);
    if (fn) fn.budget = ms;
    else
      problems.push({
        file: entry,
        line: 1,
        column: 1,
        message: `budgets names ${name}, which isn't an exported async function`,
        id: "budget-name",
      });
  }
  return problems;
}
