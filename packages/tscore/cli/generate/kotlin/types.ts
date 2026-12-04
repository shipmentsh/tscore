import type { Field, Named } from "../../surface/types.ts";
import { identifier, upper } from "../language.ts";
import { comment, name, typeName } from "./names.ts";

/**
 * A named type as a @Serializable class: an enum class, a sealed interface of data classes, or a data class, or a data
 * object when it has no fields. Inside a union, a type named like one of its cases is written with its package.
 */
export function namedType(type: Named, namespace: string): string {
  const head = `${comment(type.docs, "")}@Serializable\n`;
  if (type.kind === "enum") {
    const cases = type.cases.map(
      (value) => `  @SerialName(${JSON.stringify(value)}) ${upper(identifier(value))}`,
    );
    return `${head}enum class ${type.name} {\n${cases.join(",\n")},\n}`;
  }
  if (type.kind === "union") {
    const nested = new Set(type.cases.map((c) => c.name));
    const full = (name: string) => (nested.has(name) ? `${namespace}.${name}` : name);
    const cases = type.cases.map((c) => {
      const caseHead = `${comment(c.docs, "  ")}  @Serializable\n  @SerialName(${JSON.stringify(c.tag)})`;
      if (c.fields.length === 0) return `${caseHead}\n  data object ${c.name} : ${type.name}`;
      return `${caseHead}\n  data class ${c.name}(\n${fields(c.fields, "    ", full)}\n  ) : ${type.name}`;
    });
    return `${head}sealed interface ${type.name} {\n${cases.join("\n\n")}\n}`;
  }
  if (type.fields.length === 0) return `${head}data object ${type.name}`;
  return `${head}data class ${type.name}(\n${fields(type.fields, "  ")}\n)`;
}

function fields(all: Field[], indent: string, full?: (name: string) => string): string {
  return all
    .map(
      (field) =>
        `${comment(field.docs, indent)}${indent}val ${name(field.name)}: ${typeName(field.type, full)}${field.type.kind === "optional" ? " = null" : ""},`,
    )
    .join("\n");
}
