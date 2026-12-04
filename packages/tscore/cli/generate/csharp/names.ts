import type { Param, TypeRef } from "../../surface/types.ts";
import { identifier } from "../language.ts";

const keywords = new Set(
  `abstract as base bool break byte case catch char checked class const continue decimal default delegate do double
  else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is
  lock long namespace new null object operator out override params private protected public readonly ref return sbyte
  sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe
  ushort using virtual void volatile while`.split(/\s+/),
);

/** A parameter or local's name: a keyword gets an @. */
export const local = (name: string) => (keywords.has(name) ? `@${name}` : name);

/** A property's backing field. */
export const field = (name: string) => `_${identifier(name)}`;

export const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function comment(text: string, indent: string): string {
  return text
    ? `${indent}/// <summary>${xml(text).split("\n").join(`\n${indent}/// `)}</summary>\n`
    : "";
}

/** Parameters: an optional one before a required one gets no default, which C# allows only at the end. */
export function params(all: Param[]): string {
  const lastRequired = all.findLastIndex((p) => !p.optional);
  return all
    .map(
      (p, i) =>
        `${typeName(p.type)} ${local(p.name)}${p.optional && i > lastRequired ? " = null" : ""}`,
    )
    .join(", ");
}

/** A call's arguments as the JSON array the core reads. */
export function args(params: Param[]): string {
  return `Engine.Arguments(${params.map((p) => `Encode(${local(p.name)})`).join(", ")})`;
}

/** A type as C# writes it. full names a named type where a nested one of the same name would hide it. */
export function typeName(type: TypeRef, full = (name: string) => name): string {
  switch (type.kind) {
    case "string":
      return "string";
    case "number":
      return "double";
    case "int":
      return "long";
    case "boolean":
      return "bool";
    case "array":
      return `List<${typeName(type.of, full)}>`;
    case "map":
      return `Dictionary<string, ${typeName(type.of, full)}>`;
    case "optional":
      return `${typeName(type.of, full)}?`;
    case "named":
      return full(type.name);
  }
}

/** A field's initializer: strings and collections start empty, the rest at their default. */
export function zero(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return ' = ""';
    case "array":
    case "map":
      return " = []";
    default:
      return "";
  }
}
