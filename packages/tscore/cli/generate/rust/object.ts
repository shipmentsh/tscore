import type { Model, TypeRef } from "../../surface/types.ts";
import { type Holder, valueType } from "../language.ts";
import { accessors, action, borrowed, type Copies, receiver, stream } from "./members.ts";
import { bare, comment, kebab, snake, typeName } from "./names.ts";

/** The core or a screen model, as its GObject class gets it. */
type RustObject = Holder & { className: string; docs: string; model: Model | null };

/** A GObject for the core or a screen model: its values as properties that notify, its events, and its actions. `open`
 * makes one, and `more` are its own methods. */
export function gobject(object: RustObject, open: string, more: string[], copies: Copies): string {
  const { className } = object;
  const module = `imp_${bare(className)}`;
  const model = object.model ? "self.imp().model.get()" : "0";
  const methods = [
    ...object.values.map((value) => accessors(value, model, copies)),
    ...object.events.map(stream),
    ...object.functions.map((fn) => action(fn, model)),
  ];
  return `mod ${module} {
    use super::*;

${imp(object, copies)}
}

glib::wrapper! {
${comment(object.docs, "    ")}    pub struct ${className}(ObjectSubclass<${module}::${className}>);
}

impl ${className} {
${[open, ...more].join("\n\n")}

    fn engine(&self) -> &tscore::Engine {
        self.imp().engine.get().expect("the core's engine")
    }

${methods.join("\n\n")}

${receiver(object)}
}
`;
}

/** The GObject's implementation: its cells, and its properties' specs, reads and writes. */
function imp(object: RustObject, copies: Copies): string {
  const { className, values } = object;
  const fields = [
    "        pub engine: std::cell::OnceCell<tscore::Engine>,",
    ...(object.model ? ["        pub model: std::cell::Cell<i64>,"] : []),
    ...values.flatMap((value) => [
      `        pub ${snake(value.name)}: std::cell::RefCell<${typeName(valueType(value.type))}>,`,
      ...(value.role === "input"
        ? [`        pub ${bare(value.name)}_sync: tscore::InputSync,`]
        : []),
    ]),
    ...object.events.map(
      (value) => `        pub ${snake(value.name)}: tscore::CoreEvents<${typeName(value.type)}>,`,
    ),
    ...object.functions.map((fn) => `        pub ${bare(fn.name)}_status: tscore::ActionStatus,`),
  ];
  const specs = values.map(
    (value) =>
      `                    ${paramSpec(value.type, kebab(value.name), value.role === "input") ?? `glib::ParamSpecObject::builder::<glib::BoxedAnyObject>("${kebab(value.name)}").read_only().build()`},`,
  );
  const reads = values.map(
    (value) =>
      `                "${kebab(value.name)}" => ${paramSpec(value.type, "", false) ? `self.${snake(value.name)}.borrow().to_value()` : `glib::BoxedAnyObject::new(${borrowed(value, "self", copies)}).to_value()`},`,
  );
  const writes = values
    .filter((value) => value.role === "input" && paramSpec(value.type, "", true))
    .map(
      (value) =>
        `                "${kebab(value.name)}" => self.obj().set_${bare(value.name)}(value.get().expect("${kebab(value.name)} is a ${typeName(value.type)}")),`,
    );
  const setProperty = `
        fn set_property(&self, _id: usize, value: &glib::Value, spec: &glib::ParamSpec) {
            match spec.name() {
${writes.join("\n")}
                name => unreachable!("${className} can't set {name}"),
            }
        }
`;
  const dispose = `
        /// The screen went: the core stops this model.
        fn dispose(&self) {
            if let Some(engine) = self.engine.get() {
                engine.release(self.model.get());
            }
        }
`;
  return `    #[derive(Default)]
    pub struct ${className} {
${fields.join("\n")}
    }

    #[glib::object_subclass]
    impl ObjectSubclass for ${className} {
        const NAME: &'static str = "${className}";
        type Type = super::${className};
    }

    impl ObjectImpl for ${className} {
        fn properties() -> &'static [glib::ParamSpec] {
            static PROPERTIES: std::sync::OnceLock<Vec<glib::ParamSpec>> = std::sync::OnceLock::new();
            PROPERTIES.get_or_init(|| {
                vec![
${specs.join("\n")}
                ]
            })
        }

        fn property(&self, _id: usize, spec: &glib::ParamSpec) -> glib::Value {
            match spec.name() {
${reads.join("\n")}
                name => unreachable!("${className} has no property {name}"),
            }
        }
${writes.length ? setProperty : ""}${object.model ? dispose : ""}    }`;
}

/** A value's property spec, for the types GObject has one for; the rest are BoxedAnyObject, read with their typed getter. */
function paramSpec(type: TypeRef, name: string, writable: boolean): string | null {
  const spec = (kind: string) =>
    `glib::ParamSpec${kind}::builder("${name}")${writable ? "" : ".read_only()"}.build()`;
  switch (type.kind) {
    case "boolean":
      return spec("Boolean");
    case "string":
      return spec("String");
    case "number":
      return spec("Double");
    case "int":
      return spec("Int64");
    case "optional":
      return type.of.kind === "string" ? spec("String") : null;
    default:
      return null;
  }
}
