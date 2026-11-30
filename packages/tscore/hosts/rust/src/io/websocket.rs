use std::cell::RefCell;
use std::collections::HashMap;

use soup::prelude::*;

use super::{on_main, session, soup_message};
use crate::encode;
use crate::engine::{Engine, Outgoing};

thread_local! {
    static SOCKETS: RefCell<HashMap<(u32, i64), soup::WebsocketConnection>> = RefCell::new(HashMap::new());
}

impl Engine {
    pub(super) fn open_socket(&self, mut message: Outgoing) {
        let Some(address) = self.granted_url("net.websocket", &mut message) else { return };
        let engine = self.clone();
        on_main(move || {
            glib::spawn_future_local(async move { engine.open_socket_on_main(address, message).await });
        });
    }

    /// Answers the socket's request with each piece of news: open, message, error and close, the last one ending it.
    async fn open_socket_on_main(self, address: String, message: Outgoing) {
        let id = message.id;
        let Some(request) = soup_message("GET", &address, &message.headers) else {
            return self.refuse(id, "invalid", &format!("{address} isn't a URL"));
        };
        let protocols: Vec<&str> = message.protocols.iter().map(String::as_str).collect();
        let socket = match session(&self).websocket_connect_async_future(&request, None, &protocols, glib::Priority::DEFAULT).await {
            Ok(socket) => socket,
            Err(_) => return self.socket_closed(id, 0, ""),
        };
        if !self.is_running() {
            return socket.close(1001, None);
        }
        let key = (self.generation, id);
        let engine = self.clone();
        socket.connect_message(move |_, _, bytes| {
            engine.answer(id, true, &format!(r#"{{"type":"message","data":{}}}"#, encode(&String::from_utf8_lossy(bytes))), true);
        });
        let engine = self.clone();
        socket.connect_closed(move |socket| {
            SOCKETS.with_borrow_mut(|sockets| sockets.remove(&key));
            engine.socket_closed(id, socket.close_code(), socket.close_data().as_deref().unwrap_or(""));
        });
        SOCKETS.with_borrow_mut(|sockets| sockets.insert(key, socket));
        self.answer(id, true, r#"{"type":"open"}"#, true);
    }

    pub(super) fn on_socket(&self, id: Option<i64>, work: impl FnOnce(&soup::WebsocketConnection) + Send + 'static) {
        let key = (self.generation, id.unwrap_or(0));
        on_main(move || {
            SOCKETS.with_borrow(|sockets| {
                if let Some(socket) = sockets.get(&key) {
                    work(socket);
                }
            });
        });
    }

    /// A socket closed. Without a close frame (code 0 here) it's 1006, which a browser reports as an error first.
    fn socket_closed(&self, id: i64, code: u16, reason: &str) {
        let code = if code == 0 { 1006 } else { code };
        if code == 1006 {
            self.answer(id, true, r#"{"type":"error"}"#, true);
        }
        self.answer(id, true, &format!(r#"{{"type":"close","code":{code},"reason":{}}}"#, encode(reason)), false);
    }

    /// Closes the sockets of every core but the running one.
    pub(super) fn close_old_sockets(&self) {
        let running = self.generation;
        on_main(move || {
            let sockets = SOCKETS.with_borrow(Clone::clone);
            for ((generation, _), socket) in sockets {
                if generation != running {
                    socket.close(1001, None);
                }
            }
        });
    }
}
