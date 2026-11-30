import { docsOf, ts } from "../syntax.ts";
import { asyncFn, paramsOf } from "./functions.ts";
import { madeBy } from "./literals.ts";
import { fail } from "./problems.ts";
import { callsOf, promised, type Reader } from "./reader.ts";
import type { Model } from "./types.ts";
import { valueKind, valueOf } from "./values.ts";

/** A screen model: a function that returns states, inputs, derived values, events and async functions. */
export function modelOf(
  reader: Reader,
  name: string,
  symbol: ts.Symbol,
  signature: ts.Signature,
  at: ts.Node,
): Model | null {
  const returned = reader.checker.getReturnTypeOfSignature(signature)!;
  if (
    promised(reader, returned) ||
    !(returned.flags & ts.TypeFlags.Object) ||
    callsOf(reader, returned).length > 0
  )
    return null;
  const model: Model = {
    name,
    className: `${name[0]!.toUpperCase()}${name.slice(1)}Model`,
    docs: docsOf(symbol),
    params: paramsOf(reader, signature, at),
    values: [],
    events: [],
    functions: [],
  };
  for (const property of reader.checker.getPropertiesOfType(returned))
    addPart(reader, model, property, at);
  return model;
}

function addPart(reader: Reader, model: Model, property: ts.Symbol, at: ts.Node): void {
  const declaration = property.valueDeclaration ?? at;
  const type = reader.checker.getTypeOfSymbolAtLocation(property, declaration);
  const made = madeBy(reader, declaration);
  const signature = callsOf(reader, type)[0];
  const name = ts.symbolName(property);
  if (signature) {
    const fn = asyncFn(reader, name, property, signature, declaration, made);
    if (fn.replay)
      fail(
        declaration,
        "surface-replay",
        "replay is for functions the core exports: a reload opens screen models again",
      );
    model.functions.push(fn);
    return;
  }
  if (!valueKind(type))
    return fail(
      declaration,
      "surface-model-part",
      `${model.name} returns ${name}, which isn't a state, input, derived value, events or async function`,
    );
  const value = valueOf(reader, name, property, type, declaration, made);
  if (!("role" in value)) return void model.events.push(value);
  if (value.keep)
    fail(
      declaration,
      "surface-keep-model",
      `${name} is in a screen model, so it isn't kept; keep a state the core exports instead`,
    );
  model.values.push(value);
}
