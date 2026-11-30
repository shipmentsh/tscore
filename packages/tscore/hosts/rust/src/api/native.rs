use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::{CoreError, encode};

/// A native method's arguments, read in order as their types.
pub struct NativeArguments {
    values: std::vec::IntoIter<serde_json::Value>,
}

impl NativeArguments {
    pub(crate) fn parse(json: &str) -> Result<Self, CoreError> {
        let values: Vec<serde_json::Value> = serde_json::from_str(json).map_err(|_| CoreError::invalid("a native call's arguments aren't a list"))?;
        Ok(NativeArguments { values: values.into_iter() })
    }

    /// The next argument, as null when the core left it out.
    pub fn read<T: DeserializeOwned>(&mut self) -> Result<T, CoreError> {
        serde_json::from_value(self.values.next().unwrap_or_default()).map_err(|error| CoreError::invalid(format!("a native call's argument couldn't be read: {error}")))
    }
}

/// A call to a native interface's method, for the generated code to hand to the app's implementation on the main loop.
pub struct NativeRequest {
    /// The request's id; 0 for a notice nobody answers.
    pub id: i64,
    /// The core that made it.
    pub(crate) generation: u32,
    /// The interface's name in TypeScript.
    pub interface: String,
    /// The method's name in TypeScript.
    pub method: String,
    /// Its arguments.
    pub arguments: NativeArguments,
}

/// What a native method gives back.
pub enum NativeResult {
    /// A value as JSON.
    Value(String),
    /// Nothing: a notice, or a call without a result.
    None,
    /// Values as JSON, until the sender closes.
    Stream(async_channel::Receiver<String>),
}

impl NativeResult {
    /// A value, as JSON.
    pub fn value<T: Serialize>(value: &T) -> Self {
        NativeResult::Value(encode(value))
    }

    /// Passes on each value the app sends until it closes its sender, or the core stops the stream.
    pub fn stream<T: Serialize + 'static>(values: async_channel::Receiver<T>) -> Self {
        let (sender, receiver) = async_channel::unbounded();
        glib::spawn_future_local(async move {
            while let Ok(value) = values.recv().await {
                if sender.send(encode(&value)).await.is_err() {
                    break;
                }
            }
        });
        NativeResult::Stream(receiver)
    }
}
