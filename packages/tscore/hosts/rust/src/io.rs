//! The core's I/O. Requests arrive on the core's thread: SQLite is handled there, files on one worker thread in the
//! order asked, network and secrets on GLib's main loop. Answers go back through the engine's inbox.

mod crypto;
mod fetch;
mod files;
mod grants;
mod handlers;
mod key_values;
mod secrets;
mod sqlite;
mod timers;
mod websocket;

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Mutex;

use crate::engine::{Engine, Outgoing};

pub(crate) use crypto::Jwk;
use files::app_path;
pub(crate) use files::write_atomically;
pub(crate) use grants::Grants;
pub use handlers::Handlers;

/// The I/O state the core's thread and the main loop share.
#[derive(Default)]
pub(crate) struct Io {
    timers: Mutex<HashMap<(u32, i64), glib::SourceId>>,
    /// Open databases by the id of the request that opened them.
    databases: Mutex<HashMap<i64, rusqlite::Connection>>,
}

thread_local! {
    static SESSION: RefCell<Option<soup::Session>> = const { RefCell::new(None) };
}

impl Engine {
    pub(crate) fn handle_io(&self, message: Outgoing) {
        let id = message.id;
        match message.op.as_str() {
            "timer" => self.start_timer(id, message.ms.unwrap_or(0.0)),
            "cancel" => self.cancel_timer(message.target.unwrap_or(0)),
            "fetch" => self.fetch(message),
            "fetch.cancel" => self.cancel_fetch(message.target.unwrap_or(0)),
            "websocket.open" => self.open_socket(message),
            "websocket.send" => self.on_socket(message.socket, move |socket| socket.send_text(message.data.as_deref().unwrap_or(""))),
            "websocket.close" => self.on_socket(message.socket, move |socket| socket.close(message.code.unwrap_or(1000), message.reason.as_deref())),
            "sqlite.open" | "sqlite.exec" | "sqlite.run" | "sqlite.get" | "sqlite.all" | "sqlite.close" => self.sqlite(message),
            "secret.get" | "secret.set" | "secret.delete" => self.secret(message),
            "kv.get" | "kv.set" | "kv.delete" | "kv.keys" => self.key_value(&message),
            "file.read" | "file.write" | "file.list" | "file.delete" => self.file(message),
            "crypto.digest" | "crypto.hmac" | "crypto.encrypt" | "crypto.decrypt" | "crypto.pbkdf2" | "crypto.generate" | "crypto.sign" | "crypto.verify" | "crypto.derive" => self.crypto(message),
            "log" => self.log(message.level.as_deref().unwrap_or("info"), message.message.as_deref().unwrap_or("")),
            op => self.refuse(id, "invalid", &format!("The host has no handler for {op}")),
        }
    }

    /// A dev reload: the old core's timers, fetches, sockets and databases end, while its thread is stopped.
    pub(crate) fn stop_io(&self) {
        self.stop_timers();
        self.cancel_old_fetches();
        self.shared.io.databases.lock().unwrap().clear();
        self.close_old_sockets();
    }

    fn refuse_grant(&self, id: i64, kind: &str, value: &str) {
        self.refuse(id, "refused", &format!("The core needs the grant \"{kind} {value}\": add it to the grants its entry file exports"));
    }

    fn settle_io<E: std::fmt::Display>(&self, id: i64, result: Result<String, E>) {
        match result {
            Ok(value) => self.answer(id, true, &value, false),
            Err(error) => self.refuse(id, "error", &error.to_string()),
        }
    }

    /// The request's URL, checked and granted, for fetch and WebSocket; refused otherwise.
    fn granted_url(&self, kind: &str, message: &mut Outgoing) -> Option<String> {
        let given = message.url.take().unwrap_or_default();
        self.checked_url(message.id, kind, &given)
    }

    /// A URL checked and granted, for a request or a redirect it follows; refused otherwise.
    fn checked_url(&self, id: i64, kind: &str, given: &str) -> Option<String> {
        let Ok(address) = glib::Uri::parse(given, glib::UriFlags::ENCODED).map(|uri| uri.to_str().to_string()) else {
            self.refuse(id, "invalid", &format!("{given} isn't a URL"));
            return None;
        };
        if !self.shared.grants.allows_url(kind, &address) {
            self.refuse_grant(id, kind, &origin(&address));
            return None;
        }
        Some(address)
    }
}

fn on_main(work: impl FnOnce() + Send + 'static) {
    glib::MainContext::default().invoke(work);
}

/// The app's session, made once on the main loop.
fn session(engine: &Engine) -> soup::Session {
    SESSION.with_borrow_mut(|session| session.get_or_insert_with(engine.shared.handlers.session).clone())
}

fn soup_message(method: &str, address: &str, headers: &[(String, String)]) -> Option<soup::Message> {
    let request = soup::Message::new(method, address).ok()?;
    if let Some(sent) = request.request_headers() {
        for (name, value) in headers {
            sent.append(name, value);
        }
    }
    Some(request)
}

/// The scheme, host and port of a URL, for the grant a refusal names.
fn origin(address: &str) -> String {
    match glib::Uri::parse(address, glib::UriFlags::NONE) {
        Ok(uri) => match (uri.scheme(), uri.host(), uri.port()) {
            (scheme, Some(host), -1) => format!("{scheme}://{host}"),
            (scheme, Some(host), port) => format!("{scheme}://{host}:{port}"),
            _ => address.to_string(),
        },
        Err(_) => address.to_string(),
    }
}
