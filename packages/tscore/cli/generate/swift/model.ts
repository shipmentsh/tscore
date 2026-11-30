import type { Model } from "../../surface/types.ts";
import { action, actionClass, eventProperty, preview, receiver, valueProperty } from "./members.ts";
import { comment, name } from "./names.ts";

/** A screen model: it opens in the core when first read or called, and closes when the screen lets it go. */
export function modelClass(model: Model): string {
  const members = [
    ...model.values.map((value) => valueProperty(value, "handle.id")),
    ...model.events.map((value) => eventProperty(value, true)),
    ...model.functions.map(
      (fn) =>
        `${comment(fn.docs, "  ")}  public let ${name(fn.name)}: ${model.className}.${actionClass(fn)}`,
    ),
  ];
  const actions = model.functions.map((fn) => action(fn).replace(/\n(?=.)/g, "\n  "));
  return `
${comment(model.docs, "")}@MainActor @Observable
public final class ${model.className} {
${members.join("\n")}

  @ObservationIgnored private let engine: Engine
  @ObservationIgnored private let handle: ModelHandle

  init(_ engine: Engine, _ arguments: String) {
    self.engine = engine
    handle = ModelHandle(engine, "${model.name}", arguments)
${model.functions.map((fn) => `    ${name(fn.name)} = ${actionClass(fn)}(engine, handle)`).join("\n")}
    handle.listener = { [weak self] kind, name, value, echo in self?.receive(kind, name, value, echo) }
  }

${preview(model.className, model.values, `${model.className}(Engine.preview(), "[]")`, (value) => `${value.name}Value`)}

${receiver(model, true)}
}
${actions.length ? `\nextension ${model.className} {${actions.join("\n")}\n}` : ""}`;
}
