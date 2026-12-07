// Reads a core's public surface with the TypeScript checker: its exported functions, values, screen models and grants,
// the native interfaces it calls, and the types they use.
import { isExportDeclaration, ts } from "../syntax.ts";
import { applyBudgets, readBudgets } from "./budgets.ts";
import { asyncFn } from "./functions.ts";
import { readGrants } from "./grants.ts";
import { isCallTo, madeBy } from "./literals.ts";
import { modelOf } from "./models.ts";
import { checkMembers, checkName, identifier, upper } from "./names.ts";
import { nativeCalls, nativeOf } from "./natives.ts";
import { collect, fail, type Problem, sorted, SurfaceError } from "./problems.ts";
import { callsOf, createReader, type Reader } from "./reader.ts";
import type { Named, Surface } from "./types.ts";
import { valueKind, valueOf } from "./values.ts";

export function readSurface(program: ts.Program, entry: string): Surface {
  const { surface, problems } = readSurfaceParts(program, entry);
  if (problems.length > 0) throw new SurfaceError(problems);
  return surface;
}

/** The surface's readable parts, and the problems of the rest: enough to compile the core and find its other problems. */
export function readSurfaceParts(
  program: ts.Program,
  entry: string,
): { surface: Surface; problems: Problem[] } {
  const reader = createReader(program);
  const source = program.getSourceFile(entry);
  if (!source) throw new Error(`${entry} isn't part of the program`);
  const module = reader.checker.getSymbolAtLocation(source);
  const surface: Surface = {
    types: [],
    functions: [],
    states: [],
    events: [],
    models: [],
    natives: [],
    grants: [],
    where: reader.where,
  };
  const problems: Problem[] = [];
  const budgets = new Map<string, number>();
  for (const call of nativeCalls(program, reader.checker))
    collect(problems, () => addNative(reader, surface, call.node));
  for (const [name, exported] of module ? exportsOf(reader.checker, module) : [])
    collect(problems, () => readExport(reader, surface, budgets, name, exported));
  problems.push(...applyBudgets(budgets, surface.functions, entry));
  if (problems.length === 0) collect(problems, () => checkNames(reader, surface, module));
  surface.types = [...reader.named.values()].filter((type): type is Named => type !== null);
  return { surface, problems: sorted(problems) };
}

/** Refuses names that would meet in the generated APIs: members of one class, and classes named like a type. */
function checkNames(reader: Reader, surface: Surface, module: ts.Symbol | undefined): void {
  const exports = module ? exportsOf(reader.checker, module) : new Map<string, ts.Symbol>();
  const at = (name: string) => exports.get(name)?.declarations[0] ?? module!.declarations[0]!;
  const { states: values, events, functions } = surface;
  checkMembers("core", { values, events, functions }, at);
  for (const model of surface.models) checkMembers("model", model, () => at(model.name));
  const classes = [
    ...surface.functions.map((fn) => [`${upper(fn.name)}Action`, fn.name]),
    ...surface.models.flatMap((model) => [
      [model.className, model.name],
      ...model.functions.map((fn) => [`${upper(fn.name)}Action`, model.name]),
    ]),
  ];
  for (const [className, name] of classes)
    if (reader.named.has(className!))
      fail(
        at(name!),
        "surface-member-name",
        `${name} makes a class named ${className} in the generated APIs, which a type of the core is named too; rename one`,
      );
}

function addNative(reader: Reader, surface: Surface, call: ts.CallExpression): void {
  const native = nativeOf(reader, call);
  const known = surface.natives.find((other) => other.id === native.id);
  if (known && known.interfaceName !== native.interfaceName)
    fail(call, "native-name", `native("${native.id}") is already ${known.interfaceName}`);
  const alike = surface.natives.find(
    (other) => other.id !== native.id && identifier(other.id) === identifier(native.id),
  );
  if (alike)
    fail(
      call,
      "native-name",
      `native("${native.id}") and native("${alike.id}") both become ${identifier(native.id)} in the generated APIs; change one`,
    );
  if (!known) surface.natives.push(native);
}

/** Adds one export to the surface, or its grants or budgets. A type is written when a function or value uses it. */
function readExport(
  reader: Reader,
  surface: Surface,
  budgets: Map<string, number>,
  name: string,
  exported: ts.Symbol,
): void {
  const symbol =
    exported.flags & ts.SymbolFlags.Alias ? reader.checker.getAliasedSymbol(exported) : exported;
  const declaration = symbol.valueDeclaration;
  if (!declaration || name === "receive") return;
  if (name === "default")
    fail(
      declaration,
      "surface-default-export",
      "the generated APIs name each export: export it by name, as export async function load() or export const notes",
    );
  checkName(name, declaration);
  if (name === "grants") return void (surface.grants = readGrants(declaration));
  if (name === "budgets") return readBudgets(declaration).forEach((ms, fn) => budgets.set(fn, ms));
  const made = madeBy(reader, declaration);
  if (isCallTo(made, "native")) return;
  const type = reader.checker.getTypeOfSymbolAtLocation(symbol, declaration);

  const signature = callsOf(reader, type)[0];
  if (signature) {
    const model = modelOf(reader, name, exported, signature, declaration);
    if (model) surface.models.push(model);
    else surface.functions.push(asyncFn(reader, name, exported, signature, declaration, made));
    return;
  }
  if (valueKind(type)) {
    const value = valueOf(reader, name, exported, type, declaration, made);
    if ("role" in value) surface.states.push(value);
    else surface.events.push(value);
    return;
  }
  fail(
    declaration,
    "surface-unsupported-export",
    `${name} is exported, but the generated APIs can only see async functions, screen models, state(), input(), derived() and events(); stop exporting it or wrap it in one of those`,
  );
}

/** A module's exports, as getExportsOfModule gave them: its own, then each export * one it doesn't shadow. */
function exportsOf(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  seen = new Set<ts.Symbol>(),
): Map<string, ts.Symbol> {
  const exports = new Map<string, ts.Symbol>();
  if (seen.has(module)) return exports;
  seen.add(module);
  const star = module.getExports().get(ts.InternalSymbolName.ExportStar as ts.__String);
  for (const symbol of module.getExports().values())
    if (symbol !== star) exports.set(ts.symbolName(symbol), symbol);
  for (const declaration of star?.declarations ?? []) {
    const target =
      isExportDeclaration(declaration) && declaration.moduleSpecifier
        ? checker.getSymbolAtLocation(declaration.moduleSpecifier)
        : undefined;
    for (const [name, symbol] of target ? exportsOf(checker, target, seen) : [])
      if (name !== "default" && !exports.has(name)) exports.set(name, symbol);
  }
  return exports;
}
