import { ts } from "../syntax.ts";
import type { Named } from "./types.ts";

/** What reading one core's surface shares: its program, and the named types and declaring files found so far. */
export type Reader = {
  program: ts.Program;
  checker: ts.TypeChecker;
  /** Each named type, null while its own fields are read, for types that refer to themselves. */
  named: Map<string, Named | null>;
  where: Record<string, string>;
};

export function createReader(program: ts.Program): Reader {
  return { program, checker: program.getTypeChecker(), named: new Map(), where: {} };
}

/** Records the file a named type or native interface is declared in. */
export function declared(reader: Reader, name: string, symbol: ts.Symbol | undefined): void {
  const declaration = symbol?.declarations[0];
  if (declaration) reader.where[name] = ts.getSourceFileOfNode(declaration).fileName;
}

/** Whether a symbol is tscore's own, not one of the core's that has the same name. */
export const isTscore = (symbol: ts.Symbol | undefined) =>
  !!symbol?.declarations.some((declaration) =>
    /\/tscore\/src\/[^/]+\.ts$/.test(ts.getSourceFileOfNode(declaration).fileName),
  );

export const inPackage = (node: ts.Node) =>
  ts.getSourceFileOfNode(node).fileName.includes("/node_modules/");

/** Whether a symbol is declared in TypeScript's lib files. */
export const inLibrary = (reader: Reader, symbol: ts.Symbol | undefined) =>
  !!symbol?.declarations.some((declaration) =>
    reader.program.isSourceFileDefaultLibrary(ts.getSourceFileOfNode(declaration)),
  );

export const callsOf = (reader: Reader, type: ts.Type) =>
  reader.checker.getSignaturesOfType(type, ts.SignatureKind.Call);

export const argumentOf = (reader: Reader, type: ts.Type) =>
  reader.checker.getTypeArguments(type as ts.TypeReference)[0]!;

export const isNothing = (type: ts.Type) =>
  !!(type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined));

/** The value a Promise from the lib resolves to. */
export function promised(reader: Reader, type: ts.Type): ts.Type | undefined {
  const symbol = type.getSymbol();
  return symbol &&
    ts.symbolName(symbol) === "Promise" &&
    inLibrary(reader, symbol) &&
    type.isTypeReference()
    ? argumentOf(reader, type)
    : undefined;
}

/** A type as the checker writes it, cut short for a message. */
export function textOf(reader: Reader, type: ts.Type): string {
  const text = reader.checker.typeToString(type);
  return text.length > 100 ? `${text.slice(0, 100)}…` : text;
}
