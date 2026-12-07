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
    if (
      isShorthandPropertyAssignment(property) &&
      !(isIdentifier(property.name) && property.name.text === "sample")
    )
      fail(
        property,
        "surface-options",
        "write this option as name: literal, so tscore build can read it",
      );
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
export function sampleOf(reader: Reader, made: ts.Node | undefined): string | undefined {
  const property = objectArgument(made, 1).find(
    (p) =>
      (isPropertyAssignment(p) || isShorthandPropertyAssignment(p)) &&
      isIdentifier(p.name) &&
      p.name.text === "sample",
  );
  if (isPropertyAssignment(property))
    return JSON.stringify(literal(reader, property.initializer, true));
  if (!isShorthandPropertyAssignment(property)) return undefined;
  // { sample } names a const, as { sample: sample } does.
  const declaration = reader.checker.getShorthandAssignmentValueSymbol(property)?.valueDeclaration;
  return JSON.stringify(literal(reader, constValue(declaration) ?? property.name, true));
}

/** What a const was made with: a let or var could change before a preview reads it. */
function constValue(declaration: ts.Node | undefined): ts.Expression | undefined {
  return isVariableDeclaration(declaration) &&
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0
    ? declaration.initializer
    : undefined;
}

/** The value a state was made with, as JSON, when it's a literal: state(true), state([...]). */
export function initialOf(reader: Reader, made: ts.Node | undefined): string | undefined {
  const argument = isCallExpression(made) ? made.arguments.nodes[0] : undefined;
  if (!argument) return undefined;
  const value = literal(reader, argument, false);
  return value === notLiteral ? undefined : JSON.stringify(value);
}

const notLiteral = Symbol("not a literal");

/** The parts of a list or object, unless one isn't a literal. */
const whole = (parts: unknown[]) => (parts.includes(notLiteral) ? notLiteral : parts);

/** A literal's value, following a const's name to the literal it was made with. Strict, it fails at anything else. */
function literal(reader: Reader, node: ts.Expression, strict: boolean): unknown {
  if (isParenthesizedExpression(node) || isAsExpression(node) || isSatisfiesExpression(node))
    return literal(reader, node.expression, strict);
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
  if (isIdentifier(node)) {
    const made = constValue(reader.checker.getSymbolAtLocation(node)?.valueDeclaration);
    if (made) return literal(reader, made, strict);
  }
  if (isArrayLiteralExpression(node))
    return whole(node.elements.nodes.map((element) => literal(reader, element, strict)));
  if (isObjectLiteralExpression(node)) {
    const fields = whole(node.properties.nodes.map((property) => field(reader, property, strict)));
    return fields === notLiteral ? notLiteral : Object.fromEntries(fields as [string, unknown][]);
  }
  if (!strict) return notLiteral;
  return fail(
    node,
    "surface-sample",
    "a sample is a literal (strings, numbers, booleans, null, lists and objects), or a const made of one, so previews can show it without the core",
  );
}

function field(reader: Reader, property: ts.ObjectLiteralElementLike, strict: boolean): unknown {
  if (
    !isPropertyAssignment(property) ||
    !(isIdentifier(property.name) || isStringLiteral(property.name))
  )
    return strict
      ? fail(property, "surface-sample", "write each field of a sample as name: value")
      : notLiteral;
  const value = literal(reader, property.initializer, strict);
  return value === notLiteral ? notLiteral : [property.name.text, value];
}
