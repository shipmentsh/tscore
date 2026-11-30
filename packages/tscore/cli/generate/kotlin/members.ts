// What the core's class and each screen model's have: values, events, actions, the receiver and previews.
import type { Fn, Stream, Value } from "../../surface/types.ts";
import { type Holder, upper, valueType } from "../language.ts";
import { args, comment, name, param, typeName, zero } from "./names.ts";

export function valueProperty(value: Value, model: string): string {
  const type = typeName(valueType(value.type));
  if (value.role === "input")
    return `${comment(value.docs, "  ")}  val ${name(value.name)} = CoreInput<${type}>(${zero(value.type)}, serializer()) { engine.setInput("${value.name}", it, ${model}) }`;
  return `  private val _${value.name} = MutableStateFlow<${type}>(${zero(value.type)})\n${comment(value.docs, "  ")}  val ${name(value.name)}: StateFlow<${type}> = _${value.name}.asStateFlow()`;
}

export function eventProperty(value: Stream): string {
  const type = typeName(value.type);
  return `  private val _${value.name} = MutableSharedFlow<${type}>(extraBufferCapacity = 64)\n${comment(value.docs, "  ")}  val ${name(value.name)}: SharedFlow<${type}> = _${value.name}.asSharedFlow()`;
}

export function actionProperty(fn: Fn, model: string): string {
  return `${comment(fn.docs, "  ")}  val ${name(fn.name)} = ${upper(fn.name)}Action(engine, ${model})`;
}

/** An action: call it like a function, and collect pending and failure beside it. */
export function action(fn: Fn): string {
  const call = `call("${fn.name}", ${args(fn.params)})`;
  const body =
    fn.returns === null
      ? ` {\n      ${call}\n    }`
      : `: ${typeName(fn.returns)} = Engine.decode(${call})`;
  return `
  class ${upper(fn.name)}Action internal constructor(engine: Engine, model: Int) : CoreAction(engine, model) {
${comment(fn.docs, "    ")}    suspend operator fun invoke(${fn.params.map(param).join(", ")})${body}
  }`;
}

export function receiver({ values, events }: Holder): string {
  const cases = [
    ...values.map((value) =>
      value.role === "input"
        ? `        "${value.name}" -> ${name(value.name)}.receive(value, echo)`
        : `        "${value.name}" -> _${value.name}.value = Engine.decode(value)`,
    ),
    ...events.map(
      (value) => `        "${value.name}" -> _${value.name}.tryEmit(Engine.decode(value))`,
    ),
  ];
  return `  /** On the core's thread: StateFlow and SharedFlow take values from any thread. */
  private fun receive(name: String, value: String, echo: Int) {
    try {
      when (name) {
${cases.join("\n")}
        else -> {}
      }
    } catch (error: Exception) {
      engine.report(error, name)
    }
  }`;
}

/** A copy with no core for Compose previews, filled with the given values: each defaults to the sample the core declared. */
export function preview(className: string, values: Value[], make: string): string {
  const params = values.map((value) => {
    const type = typeName(valueType(value.type));
    const sample =
      value.sample && `Engine.decode<${type}>("""${value.sample.replaceAll("$", "${'$'}")}""")`;
    return `${name(value.name)}: ${type} = ${sample ?? zero(value.type)}`;
  });
  const sets = values.map((value) =>
    value.role === "input"
      ? `      this.${name(value.name)}.value = ${name(value.name)}`
      : `      _${value.name}.value = ${name(value.name)}`,
  );
  return `  companion object {
    /** A copy with no core, for Compose previews: each value defaults to the sample the core declared, and actions do nothing. */
    fun preview(${params.join(", ")}): ${className} = ${make}.apply {
${sets.join("\n")}
    }
  }`;
}
