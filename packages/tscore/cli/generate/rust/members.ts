// What the core's GObject and each screen model's have: getters and setters that notify, event streams, actions with
// their statuses, and the receiver.
import type { Fn, Stream, TypeRef, Value } from "../../surface/types.ts";
import { type Holder, valueType } from "../language.ts";
import { args, bare, comment, kebab, param, snake, typeName } from "./names.ts";

/** Whether a value's Rust type is Copy, so it's read without a clone. */
export type Copies = (type: TypeRef) => boolean;

/** A value read from its cell. */
export function borrowed(value: Value, owner: string, copies: Copies): string {
  return copies(value.type)
    ? `*${owner}.${snake(value.name)}.borrow()`
    : `${owner}.${snake(value.name)}.borrow().clone()`;
}

/** A value's getter and change signal, and an input's setter, which sends each change to the core. */
export function accessors(value: Value, model: string, copies: Copies): string {
  const type = typeName(valueType(value.type));
  const getter = `${comment(value.docs, "    ")}    pub fn ${snake(value.name)}(&self) -> ${type} {
        ${borrowed(value, "self.imp()", copies)}
    }

    pub fn connect_${bare(value.name)}_notify<F: Fn(&Self) + 'static>(&self, f: F) -> glib::SignalHandlerId {
        self.connect_notify_local(Some("${kebab(value.name)}"), move |holder, _| f(holder))
    }`;
  if (value.role !== "input") return getter;
  return `${getter}

    /// Changes at once on this side and is sent to the core, whose echo is ignored.
    pub fn set_${bare(value.name)}(&self, value: ${type}) {
        if *self.imp().${snake(value.name)}.borrow() == value {
            return;
        }
        let json = tscore::encode(&value);
        *self.imp().${snake(value.name)}.borrow_mut() = value;
        self.notify("${kebab(value.name)}");
        self.imp().${bare(value.name)}_sync.send(self.engine().set_input("${value.name}", json, ${model}));
    }`;
}

export function stream(value: Stream): string {
  return `${comment(value.docs, "    ")}    pub fn ${snake(value.name)}(&self) -> tscore::async_channel::Receiver<${typeName(value.type)}> {
        self.imp().${snake(value.name)}.subscribe()
    }`;
}

/** An action: an async method, and its status beside it. */
export function action(fn: Fn, model: string): string {
  const call = `self.engine().call${fn.returns === null ? "::<serde::de::IgnoredAny>" : ""}("${fn.name}", ${args(fn.params)}, ${model})`;
  return `${comment(fn.docs, "    ")}    pub async fn ${snake(fn.name)}(&self${fn.params.map(param).join("")}) -> Result<${fn.returns === null ? "()" : typeName(fn.returns)}, tscore::CoreError> {
        self.imp().${bare(fn.name)}_status.track(${fn.returns === null ? `async { ${call}.await.map(drop) }` : call}).await
    }

    /// Whether ${snake(fn.name)} is running, and how its last call failed.
    pub fn ${bare(fn.name)}_status(&self) -> &tscore::ActionStatus {
        &self.imp().${bare(fn.name)}_status
    }`;
}

/** Routes the core's values and events by name. An input takes the core's value only when its own edits are all acknowledged. */
export function receiver({ values, events }: Holder): string {
  const cases = [
    ...values.map((value) => {
      const guard =
        value.role === "input" ? ` if self.imp().${bare(value.name)}_sync.accepts(value.echo)` : "";
      return `            (tscore::ValueKind::State, "${value.name}")${guard} => {
                *self.imp().${snake(value.name)}.borrow_mut() = tscore::decode(&value.value)?;
                self.notify("${kebab(value.name)}");
            }`;
    }),
    ...events.map(
      (value) =>
        `            (tscore::ValueKind::Event, "${value.name}") => self.imp().${snake(value.name)}.send(tscore::decode(&value.value)?),`,
    ),
  ];
  return `    fn receive(&self, value: &tscore::Value) -> Result<(), tscore::CoreError> {
        match (value.kind, value.name.as_str()) {
${cases.join("\n")}
            _ => {}
        }
        Ok(())
    }`;
}
