import { docsOf, hasTag, ts } from "../syntax.ts";
import { checkName } from "./names.ts";
import { fail, SurfaceError } from "./problems.ts";
import { argumentOf, callsOf, claim, inLibrary, inPackage, type Reader, textOf } from "./reader.ts";
import type { Field, TypeRef } from "./types.ts";
import { unionRef } from "./unions.ts";

const { TypeFlags } = ts;

/** What crosses in place of JavaScript's own types. */
const insteadOf: Record<string, string> = {
  Date: "the time in ms since 1970 as a number",
  Uint8Array: "the bytes as a base64 string",
  Map: "a Record, such as Record<string, number>",
  Set: "an array",
  Promise: "its value, from an async function",
};

/** A type as Swift, Kotlin, C# and Rust get it, or a problem at `at` when it can't cross. */
export function typeRef(reader: Reader, type: ts.Type, at: ts.Node, int = false): TypeRef {
  if (type.flags & TypeFlags.String) return { kind: "string" };
  if (type.flags & TypeFlags.Number) return { kind: int ? "int" : "number" };
  if (type.flags & (TypeFlags.Boolean | TypeFlags.BooleanLiteral)) return { kind: "boolean" };
  if (type.flags & TypeFlags.Union) return unionTypeRef(reader, type, at, int);
  if (reader.checker.isArrayType(type))
    return { kind: "array", of: typeRef(reader, argumentOf(reader, type), at, int) };
  if (reader.checker.isTupleType(type))
    return fail(
      at,
      "surface-type",
      `a tuple such as ${textOf(reader, type)} doesn't cross; use an object type with a name for each part`,
    );
  if (type.isLiteralType())
    return fail(
      at,
      "surface-type",
      `${textOf(reader, type)} is one value, which the generated APIs have no type for; write string or number, or name a union of the values with a type alias`,
    );
  const indexes = reader.checker.getIndexInfosOfType(type);
  const index = indexes.find((info) => info.keyType.flags & TypeFlags.String);
  if (reader.checker.getPropertiesOfType(type).length === 0) {
    if (index) return { kind: "map", of: typeRef(reader, index.type, at, int) };
    if (indexes.length > 0)
      return fail(
        at,
        "surface-type",
        `${textOf(reader, type)} has keys that aren't strings; only string keys cross, as in Record<string, number>`,
      );
  }
  if (type.flags & TypeFlags.Object) return structRef(reader, type, at);
  return fail(
    at,
    "surface-type",
    `Swift, Kotlin, C# and Rust have no type for ${textOf(reader, type)}`,
  );
}

/** A union with null or undefined in it is optional; a union of true and false is a boolean. */
function unionTypeRef(reader: Reader, type: ts.Type, at: ts.Node, int: boolean): TypeRef {
  const types = type.getTypes();
  const present = types.filter(
    (t) => !(t.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)),
  );
  const booleans = (all: readonly ts.Type[]) =>
    all.every((t) => t.flags & TypeFlags.BooleanLiteral);
  if (present.length === types.length)
    return booleans(types)
      ? { kind: "boolean" }
      : unionRef(reader, types, type.getAliasSymbol(), at);
  if (present.length === 1) return { kind: "optional", of: typeRef(reader, present[0]!, at, int) };
  // The union without null and undefined, which keeps the alias it was declared with.
  const inner = reader.checker.getNonNullableType(type);
  const alias =
    (inner?.isUnionType() && inner.getTypes().length === present.length
      ? inner.getAliasSymbol()
      : undefined) ?? type.getAliasSymbol();
  return {
    kind: "optional",
    of: booleans(present) ? { kind: "boolean" } : unionRef(reader, present, alias, at),
  };
}

/** An object type is a struct named by its alias or interface. */
function structRef(reader: Reader, type: ts.Type, at: ts.Node): TypeRef {
  if (callsOf(reader, type).length > 0)
    return fail(
      at,
      "surface-function-value",
      "a function can't cross to the generated APIs; export it as its own function instead",
    );
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  const symbolName = symbol && ts.symbolName(symbol);
  if (symbol && symbol.flags & ts.SymbolFlags.Class)
    return fail(
      at,
      "surface-class-instance",
      `${symbolName} is a class; return a plain object type instead, so it can cross as data`,
    );
  const builtIn = inLibrary(reader, symbol);
  if (builtIn && symbolName && symbolName !== "__type" && !type.getAliasSymbol())
    return fail(
      at,
      "surface-type",
      `${symbolName} doesn't cross to the generated APIs; send ${insteadOf[symbolName] ?? "a plain object with the fields they need"}`,
    );
  const name =
    symbolName && symbolName !== "__type" && symbolName !== "__object" && !builtIn
      ? symbolName
      : fail(
          at,
          "surface-unnamed-type",
          `name the type ${textOf(reader, type)} with a type alias or interface, so the generated APIs can call it a struct`,
        );
  if (claim(reader, name, symbol, at))
    reader.named.set(name, {
      kind: "struct",
      name,
      docs: docsOf(symbol),
      fields: fieldsOf(reader, type, at),
    });
  return { kind: "named", name };
}

/** An object type's properties, but `skip`. A problem in a package's type shows at the core's own line, so it says
 * which field it's in. */
export function fieldsOf(reader: Reader, type: ts.Type, at: ts.Node, skip?: string): Field[] {
  return reader.checker
    .getPropertiesOfType(type)
    .filter((property) => ts.symbolName(property) !== skip)
    .map((property) => {
      const declaration = property.valueDeclaration ?? at;
      const name = ts.symbolName(property);
      const read = reader.checker.getTypeOfSymbolAtLocation(property, declaration);
      checkName(name, declaration);
      try {
        const own = inPackage(declaration) && !inPackage(at) ? at : declaration;
        return {
          name,
          type: typeRef(reader, read, own, hasTag(property, "int")),
          docs: docsOf(property),
        };
      } catch (error) {
        if (!(error instanceof SurfaceError) || !inPackage(declaration)) throw error;
        throw new SurfaceError(
          error.problems.map((problem) => ({ ...problem, message: `${name}: ${problem.message}` })),
        );
      }
    });
}
