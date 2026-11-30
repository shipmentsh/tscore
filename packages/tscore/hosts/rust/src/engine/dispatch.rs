use super::{Engine, Outgoing, Waiting};
use crate::{CoreError, ValueKind};

impl Engine {
    /// A message from the core, on its thread inside receive or drain.
    pub(crate) fn handle(&self, bytes: &[u8]) {
        let message: Outgoing = match serde_json::from_slice(bytes) {
            Ok(message) => message,
            Err(error) => return self.log("fault", &format!("unreadable message from the core: {error}")),
        };
        match message.op.as_str() {
            "reply" => {
                if message.replay {
                    self.remember(message.id);
                }
                self.settle(message.id, Ok(message.value.unwrap_or_else(|| "null".into())));
            }
            "fail" => self.fail(message.id, message.error),
            "state" | "event" => {
                let (Some(name), Some(value)) = (message.name, message.value) else { return };
                let kind = if message.op == "state" { ValueKind::State } else { ValueKind::Event };
                self.receive_value(kind, name, value, message.model.unwrap_or(0), message.echo.unwrap_or(0));
            }
            "native" => self.native(message.id, message.name, message.method, message.args.as_deref()),
            "native.stop" => self.stop_native(message.target.unwrap_or(0)),
            "standin" => {
                self.told().stand_in = true;
                self.log("info", "this build's core runs in tscore dev: waiting for it");
            }
            _ => self.handle_io(message),
        }
    }

    fn fail(&self, id: i64, error: Option<CoreError>) {
        let error = error.unwrap_or_else(|| CoreError { name: "Error".into(), ..CoreError::new("error", "the core failed") });
        if !error.stack.is_empty() && error.code != "cancelled" {
            self.log("error", &error.stack);
        }
        if id == -1 {
            self.log("error", &format!("a call made again after the reload failed: {error}"));
        }
        self.settle(id, Err(error));
    }

    fn settle(&self, id: i64, result: Result<String, CoreError>) {
        if let Some(call) = self.shared.calls.lock().unwrap().remove(&id) {
            let _ = call.reply.try_send(result);
        }
    }

    /// A call whose function is marked replay succeeded: a reloaded core gets it again.
    fn remember(&self, id: i64) {
        if self.shared.dev.is_none() {
            return;
        }
        let mut told = self.told();
        if let Some(Waiting { function, arguments, .. }) = self.shared.calls.lock().unwrap().get(&id) {
            told.replays.retain(|(made, _)| made != function);
            told.replays.push((function.clone(), arguments.clone()));
        }
    }
}
