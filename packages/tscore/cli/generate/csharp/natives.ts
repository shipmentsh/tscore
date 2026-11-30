import type { Native, NativeMethod, TypeRef } from "../../surface/types.ts";
import { identifier, pascal } from "../language.ts";
import { comment, local, typeName } from "./names.ts";

/** A native interface: a call is an async method that can be cancelled, a notice returns nothing, a stream is an IAsyncEnumerable. */
export function nativeInterface(native: Native): string {
  const methods = native.methods.map((method) => {
    const head = `${comment(method.docs, "  ")}  `;
    const params = method.params.map((p) => `${typeName(p.type)} ${local(p.name)}`);
    if (method.kind === "notice")
      return `${head}void ${pascal(method.name)}(${params.join(", ")});`;
    const all = [...params, "CancellationToken cancellation"].join(", ");
    if (method.kind === "stream")
      return `${head}IAsyncEnumerable<${typeName(method.returns!)}> ${pascal(method.name)}(${all});`;
    return `${head}Task${method.returns ? `<${typeName(method.returns)}>` : ""} ${pascal(method.name)}Async(${all});`;
  });
  return `${comment(native.docs, "")}public interface I${native.interfaceName}\n{\n${methods.join("\n\n")}\n}`;
}

/** Hands each native call to the app's implementation, on the UI thread. */
export function provide(native: Native, json: string): string {
  return `    engine.Provide("${native.id}", async (method, arguments, cancellation) =>
    {
      switch (method)
      {
${native.methods.map((method) => provideCase(native, method, json)).join("\n")}
        default:
          throw new CoreError("invalid", $"I${native.interfaceName} has no method {method}");
      }
    });`;
}

function provideCase(native: Native, method: NativeMethod, json: string): string {
  const info = (type: TypeRef) => `${json}.Info<${typeName(type)}>()`;
  const params = method.params.map((p) => `arguments.Next(${info(p.type)})`);
  const target = `${local(identifier(native.id))}.${pascal(method.name)}`;
  const label = `        case "${method.name}":\n          `;
  if (method.kind === "notice")
    return `${label}${target}(${params.join(", ")});\n          return NativeResult.None;`;
  const all = [...params, "cancellation"].join(", ");
  if (method.kind === "stream")
    return `${label}return NativeResult.Stream(${target}(${all}), ${info(method.returns!)});`;
  if (method.returns === null)
    return `${label}await ${target}Async(${all});\n          return NativeResult.None;`;
  return `${label}return NativeResult.Of(await ${target}Async(${all}), ${info(method.returns)});`;
}
