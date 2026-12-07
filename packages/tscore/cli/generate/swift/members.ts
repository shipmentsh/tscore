// What the core's class and each screen model's have: values, events, actions, the receiver and previews.
import type { Fn, Stream, Value } from "../../surface/types.ts";
import { type Holder, upper, valueType } from "../language.ts";
import { comment, name, param, typeName, zero } from "./names.ts";

/** A stored value's backing name: inputs keep theirs apart from the public property, which also sends each change. */
export function storage(value: Value): string {
  return value.role === "input" ? `${value.name}Value` : `self.${name(value.name)}`;
}

/** A value as a property. A model's values read through its handle, which opens the model in the core on first use. */
export function valueProperty(value: Value, model: string): string {
  const type = typeName(valueType(value.type));
  const docs = comment(value.docs, "  ");
  if (value.role !== "input" && model === "0")
    return `${docs}  public private(set) var ${name(value.name)}: ${type} = ${zero(value.type)}`;
  const read = (indent: string) =>
    (model === "0" ? "" : `_ = model.id\n${indent}return `) + `${value.name}Value`;
  const backing = `  private var ${value.name}Value: ${type} = ${zero(value.type)}`;
  if (value.role !== "input")
    return `${backing}\n${docs}  public var ${name(value.name)}: ${type} {\n    ${read("    ")}\n  }`;
  return `${backing}
  @ObservationIgnored private var ${value.name}Sync = InputSync()
${docs}  public var ${name(value.name)}: ${type} {
    get {
      ${read("      ")}
    }
    set {
      ${value.name}Value = newValue
      ${value.name}Sync.send(engine.setInput("${value.name}", newValue, model: ${model}))
    }
  }`;
}

export function eventProperty(value: Stream, inModel: boolean): string {
  const events = `CoreEvents<${typeName(value.type)}>`;
  if (!inModel) return `${comment(value.docs, "  ")}  public let ${name(value.name)} = ${events}()`;
  return `  @ObservationIgnored private let ${value.name}Events = ${events}()
${comment(value.docs, "  ")}  public var ${name(value.name)}: ${events} {
    _ = model.id
    return ${value.name}Events
  }`;
}

export const actionClass = (fn: Fn) => `${upper(fn.name)}Action`;

/** An action: call it like a function, and read pending and failure beside it, from CoreAction. */
export function action(fn: Fn): string {
  const params = fn.params.map(param).join(", ");
  const args = `"${fn.name}", Engine.arguments(${fn.params.map((p) => name(p.name)).join(", ")})`;
  const call =
    fn.returns === null
      ? `public func callAsFunction(${params}) async throws {
    try await perform(${args})`
      : `@discardableResult public func callAsFunction(${params}) async throws -> ${typeName(fn.returns)} {
    try await perform(${args}, as: ${typeName(fn.returns)}.self)`;
  return `
${comment(fn.docs, "")}public final class ${actionClass(fn)}: CoreAction {
${comment(fn.docs, "  ")}  ${call}
  }
}`;
}

/** Routes the core's values and events by name. An input takes the core's value only when its own edits are all acknowledged. */
export function receiver({ values, events }: Holder, inModel: boolean): string {
  const cases = [
    ...values.map((value) => {
      const decoded = `try Engine.decode(${typeName(value.type)}.self, value)`;
      const target = inModel ? `${value.name}Value` : name(value.name);
      return value.role === "input"
        ? `      case (.state, "${value.name}"): if ${value.name}Sync.accepts(echo: echo) { ${value.name}Value = ${decoded} }`
        : `      case (.state, "${value.name}"): ${target} = ${decoded}`;
    }),
    ...events.map(
      (value) =>
        `      case (.event, "${value.name}"): try ${inModel ? `${value.name}Events` : name(value.name)}.send(value)`,
    ),
  ];
  // With nothing to decode, a catch would be unreachable, which Swift warns about.
  if (cases.length === 0)
    return `  private func receive(_ kind: Engine.ValueKind, _ name: String, _ value: String, _ echo: Int) {}`;
  return `  private func receive(_ kind: Engine.ValueKind, _ name: String, _ value: String, _ echo: Int) {
    do {
      switch (kind, name) {
${cases.join("\n")}
      default: break
      }
    } catch {
      engine.report(error, about: name)
    }
  }`;
}

/** A copy with no core for SwiftUI previews, filled with the given values: each defaults to the sample the core declared. */
export function preview(
  className: string,
  values: Value[],
  make: string,
  store: (value: Value) => string,
): string {
  const params = values.map((value) => {
    const type = typeName(valueType(value.type));
    const sample = value.sample
      ? `try! Engine.decode(${type}.self, ${rawString(value.sample)})`
      : zero(value.type);
    return `${name(value.name)}: ${type} = ${sample}`;
  });
  const sets = values.map(
    (value) => `    preview.${store(value).replace(/^self\./, "")} = ${name(value.name)}`,
  );
  return `  /// A copy with no core, for SwiftUI previews: each value defaults to the sample the core declared, and actions do nothing.
  public static func preview(${params.join(", ")}) -> ${className} {
    let preview = ${make}
${sets.join("\n")}
    return preview
  }`;
}

/** A raw string literal with more #s than any "# run in the text, so nothing in it ends the literal. */
export function rawString(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/"(#+)/g)].map((run) => run[1]!.length));
  const hashes = "#".repeat(Math.max(2, longest + 1));
  return `${hashes}"${text}"${hashes}`;
}
