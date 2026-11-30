import {
  isArrayLiteralExpression,
  isAsExpression,
  isCallExpression,
  isIdentifier,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isStringLiteral,
  isVariableDeclaration,
  ts,
} from "../syntax.ts";
import { fail } from "./problems.ts";
import type { Reader } from "./reader.ts";

/** The expression a value was made by: a const's initializer, or the one a shorthand property names. */
export function madeBy(reader: Reader, declaration: ts.Node): ts.Node | undefined {
  if (isVariableDeclaration(declaration)) return declaration.initializer;
  if (isPropertyAssignment(declaration)) {
    if (!isIdentifier(declaration.initializer)) return declaration.initializer;
    const symbol = reader.checker.getSymbolAtLocation(declaration.initializer);
    return madeBy(reader, symbol?.valueDeclaration ?? declaration.initializer);
  }
  if (isShorthandPropertyAssignment(declaration)) {
    const target = reader.checker.getShorthandAssignmentValueSymbol(declaration)?.valueDeclaration;
    return target ? madeBy(reader, target) : undefined;
  }
  return declaration;
}

/** Whether `made` calls the function named `name`, like action(fn) or native<T>("id"). */
export const isCallTo = (made: ts.Node | undefined, name: string): made is ts.CallExpression =>
  isCallExpression(made) && isIdentifier(made.expression) && made.expression.text === name;

/** The object literal a call was given at `index`. */
function objectArgument(made: ts.Node | undefined, index: number) {
  const argument = isCallExpression(made) ? made.arguments.nodes[index] : undefined;
  return isObjectLiteralExpression(argument) ? argument.properties.nodes : [];
}

/** The literal options a tscore call was made with: state(x, { keep: true }), action(fn, { calls: "queue" }). */
export function callOptions(made: ts.Node | undefined, index: number): Map<string, string> {
  const options = new Map<string, string>();
  for (const property of objectArgument(made, index)) {
    if (!isPropertyAssignment(property) || !isIdentifier(property.name)) continue;
    const key = property.name.text;
    const value = property.initializer;
    if (key === "sample") continue;
    if (value.kind === ts.SyntaxKind.TrueKeyword) options.set(key, "true");
    else if (value.kind === ts.SyntaxKind.FalseKeyword) options.set(key, "false");
    else if (isStringLiteral(value)) options.set(key, value.text);
    else
      fail(value, "surface-options", "write this option as a literal, so tscore build can read it");
  }
  return options;
}

/** The sample a value was made with, as JSON: state(x, { sample: [...] }). It must be a literal, as previews read it without the core. */
export function sampleOf(made: ts.Node | undefined): string | undefined {
  const property = objectArgument(made, 1).find(
    (p) => isPropertyAssignment(p) && isIdentifier(p.name) && p.name.text === "sample",
  ) as ts.PropertyAssignment | undefined;
  return property ? JSON.stringify(literal(property.initializer)) : undefined;
}

function literal(node: ts.Expression): unknown {
  if (isParenthesizedExpression(node) || isAsExpression(node) || isSatisfiesExpression(node))
    return literal(node.expression);
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (isNumericLiteral(node)) return Number(node.text);
  if (
    isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    isNumericLiteral(node.operand)
  )
    return -Number(node.operand.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword || (isIdentifier(node) && node.text === "undefined"))
    return null;
  if (isArrayLiteralExpression(node)) return node.elements.nodes.map(literal);
  if (isObjectLiteralExpression(node))
    return Object.fromEntries(node.properties.nodes.map(sampleField));
  return fail(
    node,
    "surface-sample",
    "a sample is a literal (strings, numbers, booleans, null, lists and objects), so previews can show it without the core",
  );
}

function sampleField(property: ts.ObjectLiteralElementLike): [string, unknown] {
  if (
    !isPropertyAssignment(property) ||
    !(isIdentifier(property.name) || isStringLiteral(property.name))
  )
    return fail(property, "surface-sample", "write each field of a sample as name: value");
  return [property.name.text, literal(property.initializer)];
}
