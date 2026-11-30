use std::future::Future;

use super::Engine;
use crate::{CoreError, NativeArguments, NativeRequest, NativeResult};

impl Engine {
    /// Hands each native call to `handle` on the main loop, and answers the core with what it gives.
    pub fn serve<F: Future<Output = Result<NativeResult, CoreError>> + 'static>(&self, natives: async_channel::Receiver<NativeRequest>, handle: impl Fn(NativeRequest) -> F + 'static) {
        let engine = self.clone();
        glib::spawn_future_local(async move {
            while let Ok(request) = natives.recv().await {
                let (id, method) = (request.id, format!("{}.{}", request.interface, request.method));
                let engine = Engine { generation: request.generation, ..engine.clone() };
                let result = handle(request);
                glib::spawn_future_local(async move { engine.reply(id, &method, result.await).await });
            }
        });
    }

    /// Answers a native call. A stream answers until it ends or the core stops it.
    async fn reply(&self, id: i64, method: &str, result: Result<NativeResult, CoreError>) {
        match result {
            Ok(NativeResult::Value(json)) => self.answer(id, true, &json, false),
            Ok(NativeResult::None) => self.answer(id, true, "null", false),
            Ok(NativeResult::Stream(values)) => {
                if !self.is_running() {
                    values.close();
                    return;
                }
                let key = (self.generation, id);
                self.shared.streams.lock().unwrap().insert(key, values.clone());
                while let Ok(value) = values.recv().await {
                    self.answer(id, true, &value, true);
                }
                self.shared.streams.lock().unwrap().remove(&key);
                self.answer(id, true, "", false);
            }
            Err(error) if id == 0 => self.log("error", &format!("{method} failed: {error}")),
            Err(error) => self.refuse(id, &error.code, &error.message),
        }
    }

    /// The core called a native method: the generated code hands it to the app.
    pub(crate) fn native(&self, id: i64, interface: Option<String>, method: Option<String>, arguments: Option<&str>) {
        match NativeArguments::parse(arguments.unwrap_or("[]")) {
            Ok(arguments) => {
                let request = NativeRequest { id, generation: self.generation, interface: interface.unwrap_or_default(), method: method.unwrap_or_default(), arguments };
                let _ = self.shared.natives.try_send(request);
            }
            Err(error) => self.refuse(id, &error.code, &error.message),
        }
    }

    /// The core stopped a native stream.
    pub(crate) fn stop_native(&self, target: i64) {
        if let Some(values) = self.shared.streams.lock().unwrap().remove(&(self.generation, target)) {
            end(values);
        }
    }
}

/// Closed and emptied, a stream's loop in reply ends at once and its sender sees the core is done.
pub(crate) fn end(values: async_channel::Receiver<String>) {
    values.close();
    while values.try_recv().is_ok() {}
}
