use std::sync::atomic::Ordering::Relaxed;
use std::time::Duration;

use serde::de::{DeserializeOwned, IgnoredAny};

use super::{Engine, Inbound, TURN_BUDGET};
use crate::{CoreError, decode, encode};

/// A call waiting for its reply.
pub(crate) struct Waiting {
    pub(crate) function: String,
    pub(crate) arguments: String,
    pub(crate) reply: async_channel::Sender<Result<String, CoreError>>,
}

impl Engine {
    /// Calls an exported function, or a screen model's action, with its arguments as a JSON array, and decodes its result.
    pub async fn call<T: DeserializeOwned>(&self, function: &str, arguments: String, model: i64) -> Result<T, CoreError> {
        let answer = self.post_call(function, &arguments, model).recv().await;
        decode(&answer.unwrap_or_else(|_| Err(CoreError::invalid("the core stopped")))?)
    }

    pub(crate) fn post_call(&self, function: &str, arguments: &str, model: i64) -> async_channel::Receiver<Result<String, CoreError>> {
        let id = self.shared.last_call.fetch_add(1, Relaxed) + 1;
        let (reply, answer) = async_channel::bounded(1);
        let waiting = Waiting { function: function.to_string(), arguments: arguments.to_string(), reply };
        let budget = self.shared.budgets.get(function).copied().unwrap_or(TURN_BUDGET);
        let message = format!(r#"{{"id":{id},"call":{},"model":{model},"args":{}}}"#, encode(function), encode(arguments));
        let mut told = self.told();
        self.shared.calls.lock().unwrap().insert(id, waiting);
        told.inbox.push_back(Inbound::ToCore { message, budget, call: id, kept: true });
        self.shared.ready.notify_one();
        answer
    }

    /// Wakes the core for a background task, and fails as timeout if it isn't done in time.
    pub async fn run_background(&self, task: &str, within: Duration) -> Result<(), CoreError> {
        match glib::future_with_timeout(within, self.call::<IgnoredAny>("tscore.background", encode(&(task,)), 0)).await {
            Ok(result) => result.map(drop),
            Err(_) => Err(CoreError::new("timeout", format!("{task} didn't finish within {within:?}"))),
        }
    }
}
