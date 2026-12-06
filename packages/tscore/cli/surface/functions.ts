import { docsOf, hasTag, isParameter, ts } from "../syntax.ts";
import { callOptions, isCallTo } from "./literals.ts";
import { checkName } from "./names.ts";
import { fail } from "./problems.ts";
import { isNothing, promised, type Reader } from "./reader.ts";
import { typeRef } from "./type-ref.ts";
import type { Calls, Fn, Param } from "./types.ts";

/** An async function, as the app calls it. Its mode comes from action(fn, { calls }) where it was made. */
export function asyncFn(
  reader: Reader,
  name: string,
  symbol: ts.Symbol,
  signature: ts.Signature,
  at: ts.Node,
  made: ts.Node | undefined,
): Fn {
  const value =
    promised(reader, reader.checker.getReturnTypeOfSignature(signature)!) ??
    fail(
      at,
      "surface-sync-function",
      `${name} must be async: everything the app calls is async from the outside`,
    );
  return {
    name,
    docs: docsOf(symbol),
    params: paramsOf(reader, signature, at),
    returns: isNothing(value) ? null : typeRef(reader, value, at, hasTag(symbol, "int")),
    ...actionOf(made),
    budget: null,
  };
}

export function paramsOf(reader: Reader, signature: ts.Signature, at: ts.Node): Param[] {
  return signature.getParameters().map((parameter) => {
    const declaration = parameter.valueDeclaration ?? at;
    checkName(ts.symbolName(parameter), declaration);
    const optional = !!(
      isParameter(parameter.valueDeclaration) &&
      (parameter.valueDeclaration.questionToken || parameter.valueDeclaration.initializer)
    );
    let type = reader.checker.getTypeOfSymbolAtLocation(parameter, declaration);
    const nullable = (type.isUnionType() ? type.getTypes() : [type]).some(
      (each) => each.flags & ts.TypeFlags.Null,
    );
    if (optional) type = reader.checker.getNonNullableType(type) ?? type;
    const ref = typeRef(reader, type, declaration, hasTag(parameter, "int"));
    return {
      name: ts.symbolName(parameter),
      type: optional && ref.kind !== "optional" ? { kind: "optional" as const, of: ref } : ref,
      optional,
      nullable,
    };
  });
}

function actionOf(made: ts.Node | undefined): { calls: Calls; replay?: true } {
  if (!isCallTo(made, "action")) return { calls: "parallel" };
  const options = callOptions(made, 1);
  const calls = options.get("calls") ?? "latest";
  if (calls !== "latest" && calls !== "queue" && calls !== "parallel")
    return fail(made, "surface-calls", `calls is latest, queue or parallel, not ${calls}`);
  return { calls, ...(options.get("replay") === "true" ? { replay: true } : {}) };
}
