import type { Native } from "../../surface/types.ts";
import { identifier } from "../language.ts";
import { comment, name, param, typeName } from "./names.ts";

/** A native interface: a call is a suspend fun, a notice returns nothing, a stream is a Flow. */
export function nativeInterface(native: Native): string {
  const methods = native.methods.map((method) => {
    const head = `${comment(method.docs, "  ")}  `;
    const signature = `${name(method.name)}(${method.params.map(param).join(", ")})`;
    if (method.kind === "call")
      return `${head}suspend fun ${signature}${method.returns ? `: ${typeName(method.returns)}` : ""}`;
    if (method.kind === "stream")
      return `${head}fun ${signature}: Flow<${typeName(method.returns!)}>`;
    return `${head}fun ${signature}`;
  });
  return `${comment(native.docs, "")}interface ${native.interfaceName} {\n${methods.join("\n\n")}\n}`;
}

/** Hands each native call to the app's implementation, and its answer back. */
export function provide(native: Native): string {
  const value = name(identifier(native.id));
  const cases = native.methods.map((method) => {
    const call = `${value}.${name(method.name)}(${method.params.map(() => "arguments.next()").join(", ")})`;
    const label = `        "${method.name}" ->`;
    if (method.kind === "notice" || method.returns === null)
      return `${label} {\n          ${call}\n          NativeResult.None\n        }`;
    if (method.kind === "stream") return `${label} NativeResult.encoding(${call})`;
    return `${label} NativeResult.Value(Engine.encode(${call}))`;
  });
  return `    engine.provide("${native.id}") { method, arguments ->
      when (method) {
${cases.join("\n")}
        else -> throw CoreError("invalid", "${native.interfaceName} has no method $method")
      }
    }`;
}
