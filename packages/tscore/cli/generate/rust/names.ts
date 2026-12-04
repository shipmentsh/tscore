import type { Param, TypeRef } from "../../surface/types.ts";

export { lineComment as comment } from "../language.ts";

const keywords = new Set(
  `abstract as async await become box break const continue do dyn else enum extern false final fn for gen if impl in
  let loop macro match mod move mut override priv pub ref return static struct trait true try type typeof unsafe
  unsized use virtual where while yield`.split(/\s+/),
);

/** Names that can't be raw identifiers either. */
const unraw = new Set(["crate", "self", "super"]);

const snakeText = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();

/** A name in snake case: a keyword as a raw identifier, and crate, self and super with _ after them. */
export function snake(name: string): string {
  const text = snakeText(name);
  if (unraw.has(text)) return `${text}_`;
  return keywords.has(text) ? `r#${text}` : text;
}

/** Snake case as it is, for names that only go inside others. */
export const bare = snakeText;

/** A GObject property's name. */
export const kebab = (name: string) => bare(name).replaceAll("_", "-");

export function param(p: Param): string {
  // An optional parameter's type is optional already: it borrows inside the Option.
  const type = p.type.kind === "optional" ? `Option<${argument(p.type.of)}>` : argument(p.type);
  return `, ${snake(p.name)}: ${type}`;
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
