import type { Model } from "../../surface/types.ts";
import {
  action,
  actionProperty,
  eventProperty,
  preview,
  receiver,
  valueProperty,
} from "./members.ts";
import { comment } from "./names.ts";

/** A screen model: it opens in the core when made, after its values exist to take the first ones, and closes when the screen lets it go. */
export function modelClass(model: Model): string {
  const members = [
    ...model.values.map((value) => valueProperty(value, "model")),
    ...model.events.map(eventProperty),
  ];
  return `
${comment(model.docs, "")}class ${model.className} internal constructor(private val engine: Engine, arguments: String) : AutoCloseable {
${members.join("\n\n")}

  private val model = engine.open("${model.name}", arguments, ::receive)
${model.functions.map((fn) => `\n${actionProperty(fn, "model")}`).join("\n")}

  /** The screen went: the core stops this model. */
  override fun close() = engine.release(model)

${preview(model.className, model.values, `${model.className}(Engine.preview(), "[]")`)}

${receiver(model)}
${model.functions.map(action).join("\n")}
}`;
}
