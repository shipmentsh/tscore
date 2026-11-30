import type { Model } from "../../surface/types.ts";
import type { Copies } from "./members.ts";
import { gobject } from "./object.ts";

/** A screen model's GObject: it opens in the core when made, and closes when disposed. */
export function modelObject(model: Model, copies: Copies): string {
  const open = `    fn open(engine: &tscore::Engine, arguments: String) -> Self {
        let model: Self = glib::Object::new();
        let (id, values) = engine.open("${model.name}", arguments);
        model.imp().model.set(id);
        engine.follow(&model, values, Self::receive);
        let _ = model.imp().engine.set(engine.clone());
        model
    }`;
  return gobject({ ...model, model }, open, [], copies);
}
