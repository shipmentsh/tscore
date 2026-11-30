import type { Param, TypeRef } from "../../surface/types.ts";

const keywords = new Set(
  `as break class continue do else false for fun if in interface is null object package return super this throw
  true try typealias typeof val var when while`.split(/\s+/),
);

/** A name as Kotlin writes it: a keyword goes in backticks. */
export const name = (text: string) => (keywords.has(text) ? `\`${text}\`` : text);

export function comment(text: string, indent: string): string {
  return text ? `${indent}/** ${text.split("\n").join(`\n${indent} * `)} */\n` : "";
}

/** A string literal, with $ kept from templating. */
export const string = (text: string) => JSON.stringify(text).replaceAll("$", "\\$");

export function param(p: Param): string {
  return `${name(p.name)}: ${typeName(p.type)}${p.optional ? " = null" : ""}`;
}

/** A call's arguments as the JSON array the core reads. */
export function args(params: Param[]): string {
  return `Engine.arguments(${params.map((p) => `Engine.encode(${name(p.name)})`).join(", ")})`;
}

export function typeName(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "String";
    case "number":
      return "Double";
    case "int":
      return "Long";
    case "boolean":
      return "Boolean";
    case "array":
      return `kotlin.collections.List<${typeName(type.of)}>`;
    case "map":
      return `kotlin.collections.Map<String, ${typeName(type.of)}>`;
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
      return "0.0";
    case "int":
      return "0L";
    case "boolean":
      return "false";
    case "array":
      return "emptyList()";
    case "map":
      return "emptyMap()";
    case "optional":
    case "named":
      return "null";
  }
}
