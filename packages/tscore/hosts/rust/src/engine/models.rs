use std::collections::HashMap;
use std::sync::atomic::Ordering::Relaxed;

use gio::prelude::*;
use serde::de::DeserializeOwned;

use super::{Engine, Inbound, TURN_BUDGET};
use crate::{CoreError, decode, encode};

/// Whether a [`Value`] is a state's new value or an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueKind {
    /// A state, input or derived value changed.
    State,
    /// An event happened.
    Event,
}

/// A changed value or an event of the core or of a screen model, as JSON, with the echo of the input that made it.
#[derive(Clone, Debug)]
pub struct Value {
    /// A state or an event.
    pub kind: ValueKind,
    /// Its name in TypeScript.
    pub name: String,
    /// Its value as JSON.
    pub value: String,
    /// The seq of the input that made the change, or 0.
    pub echo: i64,
}

/// An open screen model with its inputs' last values, to open again in a reloaded core.
pub(crate) struct Opened {
    model: String,
    arguments: String,
    pub(crate) inputs: HashMap<String, String>,
}

impl Opened {
    pub(crate) fn message(&self, id: i64) -> String {
        format!(r#"{{"id":-1,"open":{},"model":{id},"args":{}}}"#, encode(&self.model), encode(&self.arguments))
    }
}

pub(crate) fn input_message(name: &str, model: i64, value: &str, seq: i64) -> String {
    format!(r#"{{"id":-1,"input":{},"model":{model},"value":{},"seq":{seq}}}"#, encode(name), encode(value))
}

impl Engine {
    /// Opens a screen model, and gives its id and the values it sends.
    pub fn open(&self, model: &str, arguments: String) -> (i64, async_channel::Receiver<Value>) {
        let id = self.shared.last_model.fetch_add(1, Relaxed) + 1;
        let (values, received) = async_channel::unbounded();
        self.shared.listeners.lock().unwrap().insert(id, values);
        let opened = Opened { model: model.to_string(), arguments, inputs: HashMap::new() };
        let mut told = self.told();
        told.add(opened.message(id));
        if self.shared.dev.is_some() {
            told.opened.insert(id, opened);
        }
        self.shared.ready.notify_one();
        (id, received)
    }

    /// The screen closed: the core stops its model's values.
    pub fn release(&self, model: i64) {
        self.shared.listeners.lock().unwrap().remove(&model);
        let mut told = self.told();
        told.opened.remove(&model);
        told.add(format!(r#"{{"id":-1,"release":{model}}}"#));
        self.shared.ready.notify_one();
    }

    /// Sends an input's new value as JSON and gives the number its echo will carry.
    pub fn set_input(&self, name: &str, value: String, model: i64) -> i64 {
        let seq = self.shared.last_seq.fetch_add(1, Relaxed) + 1;
        let message = input_message(name, model, &value, seq);
        let mut told = self.told();
        if let Some(screen) = told.opened.get_mut(&model) {
            screen.inputs.insert(name.to_string(), value);
        }
        told.inbox.push_back(Inbound::ToCore { message, budget: TURN_BUDGET, call: 0, kept: model == 0 });
        self.shared.ready.notify_one();
        seq
    }

    /// The last value of a state marked keep, written on an earlier run, for the first window before the core is ready.
    pub fn kept<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        self.shared.keeper.read(name).and_then(|json| decode(json).ok())
    }

    /// Hands each value to the holder's receive on the main loop, while the holder lives.
    pub fn follow<T: ObjectType>(&self, holder: &T, values: async_channel::Receiver<Value>, receive: fn(&T, &Value) -> Result<(), CoreError>) {
        let weak = holder.downgrade();
        let engine = self.clone();
        glib::spawn_future_local(async move {
            while let Ok(value) = values.recv().await {
                let Some(holder) = weak.upgrade() else { break };
                if let Err(error) = receive(&holder, &value) {
                    engine.log("warn", &format!("{} couldn't be read, so it keeps its last value: {error}", value.name));
                }
            }
        });
    }

    /// A state or event from the core: kept values are written, and the model's listener gets it.
    pub(crate) fn receive_value(&self, kind: ValueKind, name: String, value: String, model: i64, echo: i64) {
        if kind == ValueKind::State && model == 0 {
            self.shared.keeper.write(&name, &value);
            if self.shared.dev.is_some() {
                self.told().states.insert(name.clone(), value.clone().into());
            }
        }
        if let Some(listener) = self.shared.listeners.lock().unwrap().get(&model) {
            let _ = listener.try_send(Value { kind, name, value, echo });
        }
    }
}
