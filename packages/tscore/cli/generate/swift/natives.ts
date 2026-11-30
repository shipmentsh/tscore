import type { Native, NativeMethod } from "../../surface/types.ts";
import { identifier } from "../language.ts";
import { comment, name, param, typeName } from "./names.ts";

/** A native interface as a protocol: a call is async throws, a notice returns nothing, a stream is an AsyncThrowingStream. */
export function nativeInterface(native: Native): string {
  const methods = native.methods.map((method) => {
    const returns =
      method.kind === "call"
        ? ` async throws${method.returns ? ` -> ${typeName(method.returns)}` : ""}`
        : method.kind === "stream"
          ? ` -> AsyncThrowingStream<${typeName(method.returns!)}, any Error>`
          : "";
    return `${comment(method.docs, "  ")}  func ${name(method.name)}(${method.params.map(param).join(", ")})${returns}`;
  });
  return `${comment(native.docs, "")}public protocol ${native.interfaceName}: Sendable {\n${methods.join("\n")}\n}`;
}

/** Hands each native call to the app's implementation, and its answer back. */
export function provide(native: Native): string {
  return `    engine.provide("${native.id}") { method, arguments in
      switch method {
${native.methods.map((method) => provideCase(native, method)).join("\n")}
      default: throw CoreError(code: "invalid", message: "${native.interfaceName} has no method \\(method)")
      }
    }`;
}

function provideCase(native: Native, method: NativeMethod): string {
  const args = method.params
    .map((p) => `${name(p.name)}: try arguments.next(${typeName(p.type)}.self)`)
    .join(", ");
  const call = `${name(identifier(native.id))}.${name(method.name)}(${args})`;
  const label = `      case "${method.name}":`;
  if (method.kind === "notice") return `${label}\n        ${call}\n        return .none`;
  if (method.kind === "stream") return `${label} return .encoding(${call})`;
  if (method.returns === null) return `${label}\n        try await ${call}\n        return .none`;
  return `${label} return .value(Engine.encode(try await ${call}))`;
}
