import type { Native, NativeMethod } from "../../surface/types.ts";
import { comment, snake, typeName } from "./names.ts";

/** A native interface as a trait: a call is async and can fail, a notice returns nothing, a stream is a channel the app sends on. */
export function nativeInterface(native: Native): string {
  const methods = native.methods.map((method) => {
    const params = method.params.map((p) => `, ${snake(p.name)}: ${typeName(p.type)}`).join("");
    const returns =
      method.kind === "call"
        ? ` -> impl std::future::Future<Output = Result<${method.returns ? typeName(method.returns) : "()"}, tscore::CoreError>>`
        : method.kind === "stream"
          ? ` -> tscore::async_channel::Receiver<${typeName(method.returns!)}>`
          : "";
    return `${comment(method.docs, "    ")}    fn ${snake(method.name)}(&self${params})${returns};`;
  });
  return `${comment(native.docs, "")}pub trait ${native.interfaceName}: 'static {\n${methods.join("\n")}\n}`;
}

/** Hands each native call to the app's implementation on the main loop; the engine answers the core with what it gives. */
export function serve(natives: Native[]): string {
  const holders = natives.map(
    (native) => `        let ${snake(native.id)} = std::rc::Rc::new(${snake(native.id)});\n`,
  );
  const clones = natives.map(
    (native) => `            let ${snake(native.id)} = ${snake(native.id)}.clone();\n`,
  );
  const cases = natives.flatMap((native) =>
    native.methods.map((method) => serveCase(native, method)),
  );
  return `${holders.join("")}        engine.serve(natives, move |request| {
${clones.join("")}            async move {
                let tscore::NativeRequest { interface, method, mut arguments, .. } = request;
                match (interface.as_str(), method.as_str()) {
${cases.join("\n")}
                    _ => Err(tscore::CoreError::invalid(format!("the app has no native {interface}.{method}"))),
                }
            }
        });
`;
}

function serveCase(native: Native, method: NativeMethod): string {
  const call = `${snake(native.id)}.${snake(method.name)}(${method.params.map(() => "arguments.read()?").join(", ")})`;
  const pattern = `                    ("${native.id}", "${method.name}") =>`;
  const none = "\n                        Ok(tscore::NativeResult::None)\n                    }";
  if (method.kind === "notice") return `${pattern} {\n                        ${call};${none}`;
  if (method.kind === "stream") return `${pattern} Ok(tscore::NativeResult::stream(${call})),`;
  if (method.returns === null)
    return `${pattern} {\n                        ${call}.await?;${none}`;
  return `${pattern} Ok(tscore::NativeResult::value(&${call}.await?)),`;
}
