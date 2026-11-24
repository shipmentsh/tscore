import { identifier } from "./generate.ts";
// Writes a core's Rust API for GTK 4: serde types, a GObject for the core and one per screen model whose properties
// notify, async actions each with an ActionStatus, and a trait per native interface the app implements.
import type {
  Field,
  Fn,
  Model,
  Named,
  Native,
  Param,
  Stream,
  Surface,
  TypeRef,
  Value,
} from "./surface.ts";

const keywords = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "static",
  "struct",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  "yield",
  "box",
  "gen",
  "try",
]);

const snake = (name: string) => {
  const text = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
  return keywords.has(text) ? `r#${text}` : text;
};
const bare = (name: string) => snake(name).replace(/^r#/, "");
const kebab = (name: string) => bare(name).replaceAll("_", "-");
const pascal = (name: string) =>
  identifier(name).replace(/^_?([a-z])/, (_, letter: string) => letter.toUpperCase());

function comment(text: string, indent: string): string {
  return text
    ? text
        .split("\n")
        .map((line) => `${indent}/// ${line}\n`)
        .join("")
    : "";
}

/** A value's property spec, for the types GObject has one for; the rest are BoxedAnyObject, read with their typed getter. */
function paramSpec(type: TypeRef, name: string, writable: boolean): string | null {
  const access = writable ? "" : ".read_only()";
  switch (type.kind) {
    case "boolean":
      return `glib::ParamSpecBoolean::builder("${name}")${access}.build()`;
    case "string":
      return `glib::ParamSpecString::builder("${name}")${access}.build()`;
    case "number":
      return `glib::ParamSpecDouble::builder("${name}")${access}.build()`;
    case "int":
      return `glib::ParamSpecInt64::builder("${name}")${access}.build()`;
    case "optional":
      return type.of.kind === "string"
        ? `glib::ParamSpecString::builder("${name}")${access}.build()`
        : null;
    default:
      return null;
  }
}

type Holder = {
  className: string;
  docs: string;
  values: Value[];
  events: Stream[];
  functions: Fn[];
  model: Model | null;
};

export function rustFile(
  surface: Surface,
  options: {
    name: string;
    className: string;
    grants: string[];
    source: string;
    dev?: { folder: string; parts: Record<string, string> };
  },
): string {
  const { name, className } = options;
  const enums = new Set(
    surface.types.filter((type) => type.kind === "enum").map((type) => type.name),
  );
  /** Whether a value's Rust type is Copy, so it's read without a clone. */
  const copies = (type: TypeRef): boolean =>
    type.kind === "named"
      ? enums.has(type.name)
      : type.kind === "optional"
        ? copies(type.of)
        : type.kind === "number" || type.kind === "int" || type.kind === "boolean";
  const core: Holder = {
    className,
    docs: `The ${name} core: its states as properties that notify, its events, and its functions as async methods.`,
    values: surface.states,
    events: surface.events,
    functions: surface.functions,
    model: null,
  };
  const natives = surface.natives.map(
    (native) => `${snake(native.id)}: impl ${native.interfaceName}`,
  );
  const budgets = surface.functions
    .filter((fn) => fn.budget !== null)
    .map((fn) => `("${fn.name}", ${fn.budget})`);
  const kept = surface.states.filter((value) => value.keep);
  const dev = options.dev
    ? `Some(tscore::Dev { folder: ${JSON.stringify(options.dev.folder)}, api: &[${Object.entries(
        options.dev.parts,
      )
        .map(([part, digest]) => `("${part}", "${digest}")`)
        .join(", ")}] })`
    : "None";
  const models = surface.models.map(
    (
      model,
    ) => `${comment(model.docs, "    ")}    pub fn ${snake(model.name)}(&self${model.params.map(param).join("")}) -> ${model.className} {
        ${model.className}::open(self.engine(), ${args(model.params)})
    }`,
  );
  const construct = `    /// Starts the core on its own thread. Make one when the app starts, on the main thread, and share it with every window.
    pub fn new(${[...natives, "handlers: tscore::Handlers"].join(", ")}) -> Self {
        let core: Self = glib::Object::new();
        let library = tscore::CoreLibrary {
            init: ${name}_init,
            drain: ${name}_drain,
            receive: ${name}_receive,
            set_callback: ${name}_set_callback,
            set_panic_sink: ${name}_set_panic_sink,
        };
        let tscore::Started { engine, values, ${surface.natives.length ? "natives" : ".."} } = tscore::Engine::start("${name}", &[${options.grants.map((grant) => JSON.stringify(grant)).join(", ")}], handlers, library, &[${budgets.join(", ")}], &[${kept.map((value) => `"${value.name}"`).join(", ")}], ${dev});
${kept.map((value) => `        if let Some(kept) = engine.kept("${value.name}") {\n            *core.imp().${bare(value.name)}.borrow_mut() = kept;\n        }\n`).join("")}        engine.follow(&core, values, Self::receive);
${surface.natives.length ? serve(surface.natives) : ""}        let _ = core.imp().engine.set(engine);
        core
    }`;
  return `// Generated by tscore from ${options.source}. Do not edit.

use glib::prelude::*;
use glib::subclass::prelude::*;

${[...surface.types.map(rustType), ...surface.natives.map(nativeTrait)].join("\n\n")}

unsafe extern "C" {
    fn ${name}_init();
    fn ${name}_drain();
    fn ${name}_receive(message: *const u8, length: usize);
    fn ${name}_set_callback(name: *const std::ffi::c_char, f: Option<unsafe extern "C" fn()>, context: *mut std::ffi::c_void) -> i32;
    fn ${name}_set_panic_sink(sink: Option<tscore::PanicSink>, context: *mut std::ffi::c_void);
}

${gobject(
  core,
  construct,
  [
    ...models,
    `    /// Wakes the core for a background task it declared with background(name, ...), from a systemd timer or a push.
    pub async fn run_background(&self, task: &str, within: std::time::Duration) -> Result<(), tscore::CoreError> {
        self.engine().run_background(task, within).await
    }`,
  ],
  copies,
)}
${surface.models.map((model) => gobject({ className: model.className, docs: model.docs, values: model.values, events: model.events, functions: model.functions, model }, "", [], copies)).join("\n")}`;
}

/** A GObject for the core or a screen model: its values as properties that notify, its events, and its actions. */
function gobject(
  holder: Holder,
  construct: string,
  more: string[],
  copies: (type: TypeRef) => boolean,
): string {
  const { className } = holder;
  const module = `imp_${bare(className)}`;
  const isModel = holder.model !== null;
  const read = (value: Value, owner: string) =>
    copies(value.type)
      ? `*${owner}.${bare(value.name)}.borrow()`
      : `${owner}.${bare(value.name)}.borrow().clone()`;
  const fields = [
    "        pub engine: std::cell::OnceCell<tscore::Engine>,",
    ...(isModel ? ["        pub model: std::cell::Cell<i64>,"] : []),
    ...holder.values.flatMap((value) => [
      `        pub ${bare(value.name)}: std::cell::RefCell<${valueType(value.type)}>,`,
      ...(value.role === "input"
        ? [`        pub ${bare(value.name)}_sync: tscore::InputSync,`]
        : []),
    ]),
    ...holder.events.map(
      (value) => `        pub ${bare(value.name)}: tscore::CoreEvents<${rust(value.type)}>,`,
    ),
    ...holder.functions.map((fn) => `        pub ${bare(fn.name)}_status: tscore::ActionStatus,`),
  ];
  const specs = holder.values.map(
    (value) =>
      `                    ${paramSpec(value.type, kebab(value.name), value.role === "input") ?? `glib::ParamSpecObject::builder::<glib::BoxedAnyObject>("${kebab(value.name)}").read_only().build()`},`,
  );
  const reads = holder.values.map(
    (value) =>
      `                "${kebab(value.name)}" => ${paramSpec(value.type, "", false) ? `self.${bare(value.name)}.borrow().to_value()` : `glib::BoxedAnyObject::new(${read(value, "self")}).to_value()`},`,
  );
  const writes = holder.values
    .filter((value) => value.role === "input" && paramSpec(value.type, "", true))
    .map(
      (value) =>
        `                "${kebab(value.name)}" => self.obj().set_${bare(value.name)}(value.get().expect("${kebab(value.name)} is a ${rust(value.type)}")),`,
    );
  const model = isModel ? "self.imp().model.get()" : "0";
  const getters = holder.values.map((value) => {
    const getter = `${comment(value.docs, "    ")}    pub fn ${snake(value.name)}(&self) -> ${valueType(value.type)} {
        ${read(value, "self.imp()")}
    }

    pub fn connect_${bare(value.name)}_notify<F: Fn(&Self) + 'static>(&self, f: F) -> glib::SignalHandlerId {
        self.connect_notify_local(Some("${kebab(value.name)}"), move |holder, _| f(holder))
    }`;
    if (value.role !== "input") return getter;
    return `${getter}

    /// Changes at once on this side and is sent to the core, whose echo is ignored.
    pub fn set_${bare(value.name)}(&self, value: ${valueType(value.type)}) {
        if *self.imp().${bare(value.name)}.borrow() == value {
            return;
        }
        let json = tscore::encode(&value);
        *self.imp().${bare(value.name)}.borrow_mut() = value;
        self.notify("${kebab(value.name)}");
        self.imp().${bare(value.name)}_sync.send(self.engine().set_input("${value.name}", json, ${model}));
    }`;
  });
  const streams = holder.events.map(
    (
      value,
    ) => `${comment(value.docs, "    ")}    pub fn ${snake(value.name)}(&self) -> tscore::async_channel::Receiver<${rust(value.type)}> {
        self.imp().${bare(value.name)}.subscribe()
    }`,
  );
  const actions = holder.functions.map((fn) => action(fn, model));
  const cases = [
    ...holder.values.map((value) => {
      const guard =
        value.role === "input" ? ` if self.imp().${bare(value.name)}_sync.accepts(value.echo)` : "";
      return `            (tscore::ValueKind::State, "${value.name}")${guard} => {
                *self.imp().${bare(value.name)}.borrow_mut() = tscore::decode(&value.value)?;
                self.notify("${kebab(value.name)}");
            }`;
    }),
    ...holder.events.map(
      (value) =>
        `            (tscore::ValueKind::Event, "${value.name}") => self.imp().${bare(value.name)}.send(tscore::decode(&value.value)?),`,
    ),
  ];
  const open = isModel
    ? `    fn open(engine: &tscore::Engine, arguments: String) -> Self {
        let model: Self = glib::Object::new();
        let (id, values) = engine.open("${holder.model!.name}", arguments);
        model.imp().model.set(id);
        engine.follow(&model, values, Self::receive);
        let _ = model.imp().engine.set(engine.clone());
        model
    }`
    : construct;
  return `mod ${module} {
    use super::*;

    #[derive(Default)]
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
${
  writes.length
    ? `
        fn set_property(&self, _id: usize, value: &glib::Value, spec: &glib::ParamSpec) {
            match spec.name() {
${writes.join("\n")}
                name => unreachable!("${className} can't set {name}"),
            }
        }
`
    : ""
}${
    isModel
      ? `
        /// The screen went: the core stops this model.
        fn dispose(&self) {
            if let Some(engine) = self.engine.get() {
                engine.release(self.model.get());
            }
        }
`
      : ""
  }    }
}

glib::wrapper! {
${comment(holder.docs, "    ")}    pub struct ${className}(ObjectSubclass<${module}::${className}>);
}

impl ${className} {
${[open, ...more].join("\n\n")}

    fn engine(&self) -> &tscore::Engine {
        self.imp().engine.get().expect("the core's engine")
    }

${[...getters, ...streams, ...actions].join("\n\n")}

    fn receive(&self, value: &tscore::Value) -> Result<(), tscore::CoreError> {
        match (value.kind, value.name.as_str()) {
${cases.join("\n")}
            _ => {}
        }
        Ok(())
    }
}
`;
}

/** An action: an async method, and its status beside it. */
function action(fn: Fn, model: string): string {
  const call = `self.engine().call${fn.returns === null ? "::<serde::de::IgnoredAny>" : ""}("${fn.name}", ${args(fn.params)}, ${model})`;
  return `${comment(fn.docs, "    ")}    pub async fn ${snake(fn.name)}(&self${fn.params.map(param).join("")}) -> Result<${fn.returns === null ? "()" : rust(fn.returns)}, tscore::CoreError> {
        self.imp().${bare(fn.name)}_status.track(${fn.returns === null ? `async { ${call}.await.map(drop) }` : call}).await
    }

    /// Whether ${snake(fn.name)} is running, and how its last call failed.
    pub fn ${bare(fn.name)}_status(&self) -> &tscore::ActionStatus {
        &self.imp().${bare(fn.name)}_status
    }`;
}

/** The arguments of a call as the JSON array the core reads: serde writes a tuple as one. */
function args(params: Param[]): string {
  return params.length
    ? `tscore::encode(&(${params.map((p) => `${snake(p.name)},`).join(" ")}))`
    : `"[]".into()`;
}

function param(p: Param): string {
  return `, ${snake(p.name)}: ${p.optional ? `Option<${argument(p.type)}>` : argument(p.type)}`;
}

/** A native interface as a trait: a call is async and can fail, a notice returns nothing, a stream is a channel the app sends on. */
function nativeTrait(native: Native): string {
  const methods = native.methods.map((method) => {
    const params = method.params.map((p) => `, ${snake(p.name)}: ${rust(p.type)}`).join("");
    const returns =
      method.kind === "call"
        ? ` -> impl std::future::Future<Output = Result<${method.returns ? rust(method.returns) : "()"}, tscore::CoreError>>`
        : method.kind === "stream"
          ? ` -> tscore::async_channel::Receiver<${rust(method.returns!)}>`
          : "";
    return `${comment(method.docs, "    ")}    fn ${snake(method.name)}(&self${params})${returns};`;
  });
  return `${comment(native.docs, "")}pub trait ${native.interfaceName}: 'static {\n${methods.join("\n")}\n}`;
}

/** Hands each native call to the app's implementation on the main loop; the engine answers the core with what it gives. */
function serve(natives: Native[]): string {
  const holders = natives
    .map((native) => `        let ${snake(native.id)} = std::rc::Rc::new(${snake(native.id)});\n`)
    .join("");
  const clones = natives
    .map((native) => `            let ${snake(native.id)} = ${snake(native.id)}.clone();\n`)
    .join("");
  const cases = natives.flatMap((native) =>
    native.methods.map((method) => {
      const call = `${snake(native.id)}.${snake(method.name)}(${method.params.map(() => "arguments.read()?").join(", ")})`;
      const pattern = `                    ("${native.id}", "${method.name}")`;
      if (method.kind === "notice")
        return `${pattern} => {\n                        ${call};\n                        Ok(tscore::NativeResult::None)\n                    }`;
      if (method.kind === "stream")
        return `${pattern} => Ok(tscore::NativeResult::stream(${call})),`;
      if (method.returns === null)
        return `${pattern} => {\n                        ${call}.await?;\n                        Ok(tscore::NativeResult::None)\n                    }`;
      return `${pattern} => Ok(tscore::NativeResult::value(&${call}.await?)),`;
    }),
  );
  return `${holders}        engine.serve(natives, move |request| {
${clones}            async move {
                let tscore::NativeRequest { interface, method, mut arguments, .. } = request;
                match (interface.as_str(), method.as_str()) {
${cases.join("\n")}
                    _ => Err(tscore::CoreError::invalid(format!("the app has no native {interface}.{method}"))),
                }
            }
        });
`;
}

function rustType(type: Named): string {
  if (type.kind === "enum") {
    const cases = type.cases
      .map((value) => `    #[serde(rename = ${JSON.stringify(value)})]\n    ${pascal(value)},`)
      .join("\n");
    return `${comment(type.docs, "")}#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]\npub enum ${type.name} {\n${cases}\n}`;
  }
  if (type.kind === "union") {
    const cases = type.cases.map((c) => {
      const head = `${comment(c.docs, "    ")}    #[serde(rename = ${JSON.stringify(c.tag)})]\n    ${c.name}`;
      return c.fields.length
        ? `${head} {\n${c.fields.map((field) => fieldLine(field, "        ", "")).join("\n")}\n    },`
        : `${head},`;
    });
    return `${comment(type.docs, "")}#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]\n#[serde(tag = "type", deny_unknown_fields)]\npub enum ${type.name} {\n${cases.join("\n")}\n}`;
  }
  const fields = type.fields.map((field) => fieldLine(field, "    ", "pub ")).join("\n");
  return `${comment(type.docs, "")}#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]\n#[serde(deny_unknown_fields)]\npub struct ${type.name} {\n${fields}\n}`;
}

function fieldLine(field: Field, indent: string, visibility: string): string {
  const rename =
    bare(field.name) === field.name
      ? ""
      : `${indent}#[serde(rename = ${JSON.stringify(field.name)})]\n`;
  const optional =
    field.type.kind === "optional"
      ? `${indent}#[serde(default, skip_serializing_if = "Option::is_none")]\n`
      : "";
  return `${comment(field.docs, indent)}${rename}${optional}${indent}${visibility}${snake(field.name)}: ${rust(field.type)},`;
}

/** A parameter's type: borrowed where Rust would borrow. */
function argument(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "&str";
    case "array":
      return `&[${rust(type.of)}]`;
    case "named":
      return `&${type.name}`;
    default:
      return rust(type);
  }
}

/** A value's Rust type: a named type has no empty value, so it's an Option until the core sends its first. */
function valueType(type: TypeRef): string {
  return type.kind === "named" ? `Option<${type.name}>` : rust(type);
}

function rust(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "String";
    case "number":
      return "f64";
    case "int":
      return "i64";
    case "boolean":
      return "bool";
    case "array":
      return `Vec<${rust(type.of)}>`;
    case "map":
      return `std::collections::HashMap<String, ${rust(type.of)}>`;
    case "optional":
      return `Option<${rust(type.of)}>`;
    case "named":
      return type.name;
  }
}
