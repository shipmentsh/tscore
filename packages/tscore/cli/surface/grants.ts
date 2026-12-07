import {
  isArrayLiteralExpression,
  isAsExpression,
  isStringLiteral,
  isVariableDeclaration,
  position,
  ts,
} from "../syntax.ts";
import { fail } from "./problems.ts";
import type { Grant } from "./types.ts";

/** export const grants = ["net.fetch https://api.example.com"], each marked // development where it says so. */
export function readGrants(declaration: ts.Node): Grant[] {
  const value = isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  const list = isAsExpression(value) ? value.expression : value;
  if (!isArrayLiteralExpression(list) || !list.elements.nodes.every(isStringLiteral))
    return fail(
      declaration,
      "grant-shape",
      'grants must be a list of strings, like ["net.fetch https://api.example.com"]',
    );
  const file = ts.getSourceFileOfNode(declaration);
  return list.elements.nodes.map((element) => {
    const end = file.text.indexOf("\n", element.end);
    const rest = file.text.slice(element.end, end < 0 ? undefined : end);
    return {
      text: normalized((element as ts.StringLiteral).text),
      development: /\/\/\s*development\b/.test(rest),
      line: position(element).line,
    };
  });
}

/** A URL grant as hosts parse URLs (host case, default port, encoding), so every host compares the same text. */
function normalized(grant: string): string {
  const space = grant.indexOf(" ");
  const value = grant.slice(space + 1);
  if (!/^(https?|wss?):/i.test(value)) return grant;
  try {
    const url = new URL(value);
    const bare = url.href === `${url.origin}/`;
    return `${grant.slice(0, space)} ${bare ? url.origin : url.href}`;
  } catch {
    return grant;
  }
}
