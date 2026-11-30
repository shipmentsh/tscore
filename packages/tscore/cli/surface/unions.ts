import { docsOf, ts } from "../syntax.ts";
import { fail } from "./problems.ts";
import { declared, type Reader, textOf } from "./reader.ts";
import { fieldsOf } from "./type-ref.ts";
import type { TypeRef } from "./types.ts";

/** A union of string literals is an enum; a union of object types with a string `type` field is a tagged union. */
export function unionRef(
  reader: Reader,
  members: readonly ts.Type[],
  alias: ts.Symbol | undefined,
  at: ts.Node,
): TypeRef {
  const types = asDeclared(reader, members, alias);
  if (types.every((t) => t.isStringLiteralType())) {
    const name = aliasName(alias, at, "an enum");
    if (!reader.named.has(name)) {
      declared(reader, name, alias);
      const cases = types.map((t) => (t as ts.StringLiteralType).value);
      reader.named.set(name, { kind: "enum", name, docs: docsOf(alias), cases });
    }
    return { kind: "named", name };
  }
  const tags = types.map((t) => tagOf(reader, t));
  if (tags.every((tag) => tag !== null)) {
    const name = aliasName(alias, at, "an enum with cases");
    if (new Set(tags).size !== tags.length)
      fail(at, "surface-union-tags", `each case of ${name} needs its own type value`);
    if (!reader.named.has(name)) {
      reader.named.set(name, null);
      declared(reader, name, alias);
      const cases = types.map((t, i) => ({
        tag: tags[i]!,
        name: caseName(tags[i]!),
        docs: docsOf(t.getAliasSymbol() ?? t.getSymbol()),
        fields: fieldsOf(reader, t, at, "type"),
      }));
      reader.named.set(name, { kind: "union", name, docs: docsOf(alias), cases });
    }
    return { kind: "named", name };
  }
  return fail(
    at,
    "surface-type",
    `Swift and Kotlin have no type for ${types.map((t) => textOf(reader, t)).join(" | ")}; use string values, or objects that each have a different string type field`,
  );
}

function aliasName(alias: ts.Symbol | undefined, at: ts.Node, as: string): string {
  return (
    (alias && ts.symbolName(alias)) ??
    fail(
      at,
      "surface-unnamed-union",
      `name this union with a type alias, so Swift and Kotlin can call it ${as}`,
    )
  );
}

/** A union's members in the order its alias writes them: TypeScript 7 orders a union's types by when it made them. */
function asDeclared(
  reader: Reader,
  types: readonly ts.Type[],
  alias: ts.Symbol | undefined,
): readonly ts.Type[] {
  const declaration = alias?.declarations.find(
    (node) => node.kind === ts.SyntaxKind.TypeAliasDeclaration,
  ) as ts.TypeAliasDeclaration | undefined;
  if (declaration?.type.kind !== ts.SyntaxKind.UnionType) return types;
  const written = (declaration.type as ts.UnionTypeNode).types.nodes.map((node) =>
    reader.checker.getTypeFromTypeNode(node),
  );
  const same = (a: ts.Type | undefined, b: ts.Type) =>
    a === b || (!!a?.isStringLiteralType() && b.isStringLiteralType() && a.value === b.value);
  const rank = (type: ts.Type) => {
    const index = written.findIndex((candidate) => same(candidate, type));
    return index < 0 ? written.length : index;
  };
  return [...types].sort((a, b) => rank(a) - rank(b));
}

/** The string literal an object type's `type` field holds, if it has one. */
function tagOf(reader: Reader, type: ts.Type): string | null {
  const tag = reader.checker.getPropertyOfType(type, "type");
  if (!tag || !(type.flags & ts.TypeFlags.Object)) return null;
  const tagType = reader.checker.getTypeOfSymbol(tag);
  return tagType?.isStringLiteralType() ? tagType.value : null;
}

function caseName(tag: string): string {
  const camel = tag.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) =>
    (next ?? "").toUpperCase(),
  );
  return /^[A-Za-z]/.test(camel) ? camel[0]!.toUpperCase() + camel.slice(1) : `Case${camel}`;
}
