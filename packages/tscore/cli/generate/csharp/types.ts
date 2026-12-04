import type { Field, Named } from "../../surface/types.ts";
import { pascal } from "../language.ts";
import { comment, typeName, xml } from "./names.ts";

/**
 * A named type as a record, an enum written as its strings, or an abstract record told apart by its type field. Inside a
 * union, a type named like one of its cases is written with its namespace.
 */
export function namedType(type: Named, namespace: string): string {
  const docs = comment(type.docs, "");
  if (type.kind === "enum") {
    const cases = type.cases.map(
      (value) => `  [JsonStringEnumMemberName(${JSON.stringify(value)})] ${pascal(value)},`,
    );
    return `${docs}[JsonConverter(typeof(JsonStringEnumConverter<${type.name}>))]\npublic enum ${type.name}\n{\n${cases.join("\n")}\n}`;
  }
  if (type.kind === "union") {
    const nested = new Set(type.cases.map((c) => c.name));
    const full = (name: string) => (nested.has(name) ? `global::${namespace}.${name}` : name);
    const derived = type.cases.map(
      (c) => `[JsonDerivedType(typeof(${type.name}.${c.name}), ${JSON.stringify(c.tag)})]`,
    );
    const cases = type.cases.map(
      (c) =>
        `${comment(c.docs, "  ")}  public sealed record ${c.name}(${record(c.fields, "", c.name, full)}) : ${type.name};`,
    );
    return `${docs}[JsonPolymorphic(TypeDiscriminatorPropertyName = "type", UnknownDerivedTypeHandling = JsonUnknownDerivedTypeHandling.FailSerialization)]\n${derived.join("\n")}\npublic abstract record ${type.name}\n{\n  private ${type.name}() { }\n\n${cases.join("\n\n")}\n}`;
  }
  const fields = type.fields
    .filter((f) => f.docs)
    .map(
      (f) =>
        `/// <param name="${member(f, type.name)}">${xml(f.docs).split("\n").join(" ")}</param>\n`,
    );
  return `${docs}${fields.join("")}public sealed record ${type.name}(${record(type.fields, "  ", type.name)});`;
}

/**
 * A record's parameters: required ones first, optional ones defaulting to null, each named as in JSON. A member can't
 * have its record's name in C#, so that one is written with Value after it.
 */
function record(
  fields: Field[],
  indent: string,
  recordName: string,
  full?: (name: string) => string,
): string {
  const ordered = [
    ...fields.filter((f) => f.type.kind !== "optional"),
    ...fields.filter((f) => f.type.kind === "optional"),
  ];
  const params = ordered.map((f) => {
    const named = member(f, recordName);
    const name =
      named[0]!.toLowerCase() + named.slice(1) === f.name
        ? ""
        : `[property: JsonPropertyName(${JSON.stringify(f.name)})] `;
    return `${indent}${name}${typeName(f.type, full)} ${named}${f.type.kind === "optional" ? " = null" : ""}`;
  });
  return indent ? `\n${params.join(",\n")}` : params.join(", ");
}

const member = (f: Field, recordName: string) =>
  pascal(f.name) === recordName ? `${recordName}Value` : pascal(f.name);
