import type { Param, TypeRef } from "../../surface/types.ts";

export { lineComment as comment } from "../language.ts";

const keywords = new Set(
  `Any Self as associatedtype break case catch class continue default defer deinit do else enum extension fallthrough
  false fileprivate for func guard if import in init inout internal is let nil operator precedencegroup private protocol
  public repeat rethrows return self static struct subscript super switch throw throws true try var where while`.split(
    /\s+/,
  ),
);

/** A name as Swift writes it: a keyword goes in backticks. */
export const name = (text: string) => (keywords.has(text) ? `\`${text}\`` : text);

export function param(p: Param): string {
  return `${name(p.name)}: ${typeName(p.type)}${p.optional ? " = nil" : ""}`;
}

export function typeName(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "String";
    case "number":
      return "Double";
    case "int":
      return "Int";
    case "boolean":
      return "Bool";
    case "array":
      return `[${typeName(type.of)}]`;
    case "map":
      return `[String: ${typeName(type.of)}]`;
    case "optional":
      return `${typeName(type.of)}?`;
    case "named":
      return type.name;
  }
}

export function zero(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return '""';
    case "number":
    case "int":
      return "0";
    case "boolean":
      return "false";
    case "array":
      return "[]";
    case "map":
      return "[:]";
    case "optional":
    case "named":
      return "nil";
  }
}
