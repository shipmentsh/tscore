import type { Enum, Field, Named, Struct, Union, UnionCase } from "../../surface/types.ts";
import { identifier } from "../language.ts";
import { comment, name, typeName } from "./names.ts";

/** A named type as a Codable value type that reads its JSON strictly. */
export function namedType(type: Named): string {
  if (type.kind === "enum") return enumType(type);
  if (type.kind === "union") return unionType(type);
  return structType(type);
}

function enumType(type: Enum): string {
  const cases = type.cases.map((value) => {
    const raw = identifier(value) === value ? "" : ` = ${JSON.stringify(value)}`;
    return `  case ${name(identifier(value))}${raw}`;
  });
  return `${comment(type.docs, "")}public enum ${type.name}: String, Codable, Hashable, Sendable {\n${cases.join("\n")}\n}`;
}

function structType({ name: structName, docs, fields }: Struct): string {
  const properties = fields.map(
    (field) =>
      `${comment(field.docs, "  ")}  public var ${name(field.name)}: ${typeName(field.type)}`,
  );
  const params = fields.map(
    (field) =>
      `${name(field.name)}: ${typeName(field.type)}${field.type.kind === "optional" ? " = nil" : ""}`,
  );
  const identifiable = fields.some((field) => field.name === "id") ? ", Identifiable" : "";
  return `${comment(docs, "")}public struct ${structName}: Codable, Hashable, Sendable${identifiable} {
${properties.join("\n")}

  public init(${params.join(", ")}) {
${fields.map((field) => `    self.${field.name} = ${name(field.name)}`).join("\n")}
  }

  public init(from decoder: any Decoder) throws {
    try Engine.exactFields(decoder, [${fields.map((field) => JSON.stringify(field.name)).join(", ")}])
    let container = try decoder.container(keyedBy: CodingKeys.self)
${fields.map((field) => `    ${name(field.name)} = try ${decodeField(field)}`).join("\n")}
  }
}`;
}

function decodeField(field: Field): string {
  return field.type.kind === "optional"
    ? `container.decodeIfPresent(${typeName(field.type.of)}.self, forKey: .${name(field.name)})`
    : `container.decode(${typeName(field.type)}.self, forKey: .${name(field.name)})`;
}

const caseName = (tag: string) => name(identifier(tag));

/** A tagged union as an enum with associated values, read and written by its type field. */
function unionType(type: Union): string {
  const keys = [
    ...new Set(["type", ...type.cases.flatMap((c) => c.fields.map((field) => field.name))]),
  ];
  const cases = type.cases.map(
    (c) =>
      `${comment(c.docs, "  ")}  case ${caseName(c.tag)}${c.fields.length ? `(${c.fields.map((field) => `${name(field.name)}: ${typeName(field.type)}`).join(", ")})` : ""}`,
  );
  return `${comment(type.docs, "")}public enum ${type.name}: Codable, Hashable, Sendable {
${cases.join("\n")}

  private enum CodingKeys: String, CodingKey {
    case ${keys.map(name).join(", ")}
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    switch try container.decode(String.self, forKey: .type) {
${type.cases.map(decodeCase).join("\n")}
    case let other:
      throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "\\(other) isn't a case of ${type.name}")
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    switch self {
${type.cases.map(encodeCase).join("\n")}
    }
  }
}`;
}

function decodeCase(c: UnionCase): string {
  const keys = ["type", ...c.fields.map((field) => field.name)].map((key) => JSON.stringify(key));
  const fields = c.fields.map((field) => `${name(field.name)}: try ${decodeField(field)}`);
  return `    case "${c.tag}":
      try Engine.exactFields(decoder, [${keys.join(", ")}])
      self = .${caseName(c.tag)}${c.fields.length ? `(${fields.join(", ")})` : ""}`;
}

function encodeCase(c: UnionCase): string {
  const bound = c.fields.length
    ? `(${c.fields.map((field) => `let ${name(field.name)}`).join(", ")})`
    : "";
  const writes = c.fields.map(
    (field) =>
      `\n      try container.${field.type.kind === "optional" ? "encodeIfPresent" : "encode"}(${name(field.name)}, forKey: .${name(field.name)})`,
  );
  return `    case .${caseName(c.tag)}${bound}:\n      try container.encode("${c.tag}", forKey: .type)${writes.join("")}`;
}
