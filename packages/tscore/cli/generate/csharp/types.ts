import type { Field, Named } from "../../surface/types.ts";
import { pascal } from "../language.ts";
import { comment, typeName, xml } from "./names.ts";

/** A named type as a record, an enum written as its strings, or an abstract record told apart by its type field. */
export function namedType(type: Named): string {
  const docs = comment(type.docs, "");
  if (type.kind === "enum") {
    const cases = type.cases.map(
      (value) => `  [JsonStringEnumMemberName(${JSON.stringify(value)})] ${pascal(value)},`,
    );
    return `${docs}[JsonConverter(typeof(JsonStringEnumConverter<${type.name}>))]\npublic enum ${type.name}\n{\n${cases.join("\n")}\n}`;
  }
  if (type.kind === "union") {
    const derived = type.cases.map(
      (c) => `[JsonDerivedType(typeof(${type.name}.${c.name}), ${JSON.stringify(c.tag)})]`,
    );
    const cases = type.cases.map(
      (c) =>
        `${comment(c.docs, "  ")}  public sealed record ${c.name}(${record(c.fields, "")}) : ${type.name};`,
    );
    return `${docs}[JsonPolymorphic(TypeDiscriminatorPropertyName = "type", UnknownDerivedTypeHandling = JsonUnknownDerivedTypeHandling.FailSerialization)]\n${derived.join("\n")}\npublic abstract record ${type.name}\n{\n  private ${type.name}() { }\n\n${cases.join("\n\n")}\n}`;
  }
  const fields = type.fields
    .filter((f) => f.docs)
    .map(
      (f) => `/// <param name="${pascal(f.name)}">${xml(f.docs).split("\n").join(" ")}</param>\n`,
    );
  return `${docs}${fields.join("")}public sealed record ${type.name}(${record(type.fields, "  ")});`;
}

/** A record's parameters: required ones first, optional ones defaulting to null, each named as in JSON. */
function record(fields: Field[], indent: string): string {
  const ordered = [
    ...fields.filter((f) => f.type.kind !== "optional"),
    ...fields.filter((f) => f.type.kind === "optional"),
  ];
  const params = ordered.map((f) => {
    const name =
      f.name[0]!.toLowerCase() + pascal(f.name).slice(1) === f.name
        ? ""
        : `[property: JsonPropertyName(${JSON.stringify(f.name)})] `;
    return `${indent}${name}${typeName(f.type)} ${pascal(f.name)}${f.type.kind === "optional" ? " = null" : ""}`;
  });
  return indent ? `\n${params.join(",\n")}` : params.join(", ");
}
