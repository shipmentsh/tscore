import type { Param, TypeRef } from "../../surface/types.ts";

export { lineComment as comment } from "../language.ts";

const keywords = new Set(
  `as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut
  pub ref return static struct trait true type unsafe use where while yield box gen try`.split(
    /\s+/,
  ),
);

/** A name in snake case, as a raw identifier when it's a keyword. */
export function snake(name: string): string {
  const text = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
  return keywords.has(text) ? `r#${text}` : text;
}

/** Snake case without r#, for names that only go inside others. */
export const bare = (name: string) => snake(name).replace(/^r#/, "");

/** A GObject property's name. */
export const kebab = (name: string) => bare(name).replaceAll("_", "-");

export function param(p: Param): string {
  return `, ${snake(p.name)}: ${p.optional ? `Option<${argument(p.type)}>` : argument(p.type)}`;
}

/** The arguments of a call as the JSON array the core reads: serde writes a tuple as one. */
export function args(params: Param[]): string {
  return params.length
    ? `tscore::encode(&(${params.map((p) => `${snake(p.name)},`).join(" ")}))`
    : `"[]".into()`;
}

/** A parameter's type: borrowed where Rust would borrow. */
function argument(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "&str";
    case "array":
      return `&[${typeName(type.of)}]`;
    case "named":
      return `&${type.name}`;
    default:
      return typeName(type);
  }
}

export function typeName(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "String";
    case "number":
      return "f64";
    case "int":
      return "i64";
    case "boolean":
      return "bool";
    case "array":
      return `Vec<${typeName(type.of)}>`;
    case "map":
      return `std::collections::HashMap<String, ${typeName(type.of)}>`;
    case "optional":
      return `Option<${typeName(type.of)}>`;
    case "named":
      return type.name;
  }
}
