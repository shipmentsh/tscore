import { docsOf, isStringLiteral, ts } from "../syntax.ts";
import { paramsOf } from "./functions.ts";
import { isCallTo } from "./literals.ts";
import { fail } from "./problems.ts";
import {
  argumentOf,
  callsOf,
  declared,
  isNothing,
  isTscore,
  promised,
  type Reader,
} from "./reader.ts";
import { typeRef } from "./type-ref.ts";
import type { Native, NativeMethod } from "./types.ts";

/** A native<T>("id") call's interface. */
export function nativeOf(reader: Reader, call: ts.CallExpression): Native {
  const id = call.arguments.nodes[0];
  if (!isStringLiteral(id))
    return fail(
      call,
      "native-name",
      'name the native interface with a string, like native<Device>("device")',
    );
  const typeArgument = call.typeArguments?.nodes[0];
  if (!typeArgument)
    return fail(
      call,
      "native-type",
      `give native() its interface, like native<Device>("${id.text}")`,
    );
  const type = reader.checker.getTypeFromTypeNode(typeArgument);
  const symbol = type && (type.getAliasSymbol() ?? type.getSymbol());
  if (!type || !symbol || !(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)))
    return fail(
      typeArgument,
      "native-type",
      "a native interface is an interface type, like interface Device { ... }",
    );
  const methods = reader.checker
    .getPropertiesOfType(type)
    .map((property) => methodOf(reader, property, typeArgument));
  const interfaceName = ts.symbolName(symbol);
  declared(reader, interfaceName, symbol);
  return { id: id.text, interfaceName, docs: docsOf(symbol), methods };
}

function methodOf(reader: Reader, property: ts.Symbol, at: ts.Node): NativeMethod {
  const declaration = property.valueDeclaration ?? at;
  const name = ts.symbolName(property);
  const signature =
    callsOf(reader, reader.checker.getTypeOfSymbolAtLocation(property, declaration))[0] ??
    fail(declaration, "native-method", `${name} needs to be a method`);
  const returned = reader.checker.getReturnTypeOfSignature(signature)!;
  const value = promised(reader, returned);
  const method = { name, docs: docsOf(property), params: paramsOf(reader, signature, declaration) };
  if (value)
    return {
      ...method,
      kind: "call",
      returns: isNothing(value) ? null : typeRef(reader, value, declaration),
    };
  if (returned.flags & ts.TypeFlags.Void) return { ...method, kind: "notice", returns: null };
  const stream = returned.getSymbol() ?? returned.getAliasSymbol();
  if (stream && ts.symbolName(stream) === "Stream" && isTscore(stream))
    return {
      ...method,
      kind: "stream",
      returns: typeRef(reader, argumentOf(reader, returned), declaration),
    };
  return fail(
    declaration,
    "native-method",
    `${name} returns a Promise (a call the app answers), void (a notice) or a Stream (values the app keeps sending)`,
  );
}

type NativeCall = { node: ts.CallExpression; file: string; id: string };

/** Each program's native() calls: reading the surface and staging both need them, and finding them walks every file. */
const foundIn = new WeakMap<ts.Program, NativeCall[]>();

/** Each call to tscore's native() in the core's own files, outside node_modules. */
export function nativeCalls(program: ts.Program, checker = program.getTypeChecker()): NativeCall[] {
  const cached = foundIn.get(program);
  if (cached) return cached;
  const found: NativeCall[] = [];
  foundIn.set(program, found);
  for (const file of program.getSourceFiles()) {
    if (
      file.isDeclarationFile ||
      file.fileName.includes("/node_modules/") ||
      program.isSourceFileDefaultLibrary(file)
    )
      continue;
    ts.walkPreorder(file, (node) => {
      if (!isCallTo(node, "native")) return;
      const declaration = checker.getSymbolAtLocation(node.expression);
      const target =
        declaration && declaration.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(declaration)
          : declaration;
      if (!isTscore(target)) return;
      const id = node.arguments.nodes[0];
      found.push({ node, file: file.fileName, id: isStringLiteral(id) ? id.text : "" });
    });
  }
  return found;
}
