import type { Field, Named } from "../../surface/types.ts";
import { pascal } from "../language.ts";
import { comment, snake, typeName } from "./names.ts";

const derive = (traits: string) => `#[derive(${traits}, serde::Serialize, serde::Deserialize)]`;

/** A named type as a serde struct or enum that reads its JSON strictly. */
export function namedType(type: Named): string {
  const docs = comment(type.docs, "");
  if (type.kind === "enum") {
    const cases = type.cases.map(
      (value) => `    #[serde(rename = ${JSON.stringify(value)})]\n    ${pascal(value)},`,
    );
    return `${docs}${derive("Clone, Copy, Debug, PartialEq, Eq, Hash")}\npub enum ${type.name} {\n${cases.join("\n")}\n}`;
  }
  if (type.kind === "union") {
    const cases = type.cases.map((c) => {
      const head = `${comment(c.docs, "    ")}    #[serde(rename = ${JSON.stringify(c.tag)})]\n    ${c.name}`;
      if (!c.fields.length) return `${head},`;
      return `${head} {\n${c.fields.map((field) => fieldLine(field, "        ", "")).join("\n")}\n    },`;
    });
    return `${docs}${derive("Clone, Debug, PartialEq")}\n#[serde(tag = "type", deny_unknown_fields)]\npub enum ${type.name} {\n${cases.join("\n")}\n}`;
  }
  const fields = type.fields.map((field) => fieldLine(field, "    ", "pub "));
  return `${docs}${derive("Clone, Debug, PartialEq")}\n#[serde(deny_unknown_fields)]\npub struct ${type.name} {\n${fields.join("\n")}\n}`;
}

function fieldLine(field: Field, indent: string, visibility: string): string {
  const rename =
    snake(field.name).replace(/^r#/, "") === field.name
      ? ""
      : `${indent}#[serde(rename = ${JSON.stringify(field.name)})]\n`;
  const optional =
    field.type.kind === "optional"
      ? `${indent}#[serde(default, skip_serializing_if = "Option::is_none")]\n`
      : "";
  return `${comment(field.docs, indent)}${rename}${optional}${indent}${visibility}${snake(field.name)}: ${typeName(field.type)},`;
}
