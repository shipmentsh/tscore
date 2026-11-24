//! The core's I/O. Requests arrive on the core's thread: SQLite and files are handled there, network and secrets on
//! GLib's main loop. Answers go back through the engine's inbox.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Mutex;
use std::time::Duration;

use glib::translate::IntoGlib;
use rusqlite::types::{Value as SqlValue, ValueRef};
use soup::prelude::*;

use crate::{Engine, Outgoing, encode};

/// What the app can hand the core's I/O.
pub struct Handlers {
    /// Makes the session fetch and WebSocket use, on the main loop, such as one with a proxy or logging.
    pub session: fn() -> soup::Session,
    /// Where `app:/` paths, key-value files and kept values live. Defaults to the user's data folder.
    pub storage: PathBuf,
}

impl Default for Handlers {
    fn default() -> Self {
        Handlers { session: soup::Session::new, storage: glib::user_data_dir() }
    }
}

/// The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.
pub(crate) struct Grants(HashSet<String>);

impl Grants {
    pub(crate) fn new(lines: &[&str]) -> Self {
        Grants(lines.iter().map(|line| line.to_string()).collect())
    }

    /// A URL grant covers that URL, the paths under it, and its query strings, never a path that climbs out with `..`.
    fn allows_url(&self, kind: &str, url: &str) -> bool {
        let path = url.split(['?', '#']).next().unwrap_or_default().to_ascii_lowercase().replace("%2e", ".");
        if path.split('/').skip(3).any(|part| part == "." || part == "..") {
            return false;
        }
        self.0.iter().filter_map(|line| line.strip_prefix(kind)?.strip_prefix(' ')).any(|prefix| {
            url.strip_prefix(prefix).is_some_and(|rest| rest.is_empty() || prefix.ends_with('/') || rest.starts_with(['/', '?']))
        })
    }

    fn allows(&self, kind: &str, value: &str) -> bool {
        self.0.contains(&format!("{kind} {value}"))
    }
}

/// The I/O state the core's thread and the main loop share.
#[derive(Default)]
pub(crate) struct Io {
    timers: Mutex<HashMap<(u32, i64), glib::SourceId>>,
    /// Open databases by the id of the request that opened them.
    databases: Mutex<HashMap<i64, rusqlite::Connection>>,
}

thread_local! {
    static SESSION: RefCell<Option<soup::Session>> = const { RefCell::new(None) };
    static SOCKETS: RefCell<HashMap<(u32, i64), soup::WebsocketConnection>> = RefCell::new(HashMap::new());
    static KEYRING: RefCell<Option<Rc<oo7::Keyring>>> = const { RefCell::new(None) };
}

impl Engine {
    pub(crate) fn handle_io(&self, message: Outgoing) {
        let id = message.id;
        match message.op.as_str() {
            "timer" => self.start_timer(id, message.ms.unwrap_or(0.0)),
            "cancel" => self.cancel_timer(message.target.unwrap_or(0)),
            "fetch" => self.fetch(message),
            "websocket.open" => self.open_socket(message),
            "websocket.send" => self.on_socket(message.socket, move |socket| socket.send_text(message.data.as_deref().unwrap_or(""))),
            "websocket.close" => self.on_socket(message.socket, move |socket| socket.close(message.code.unwrap_or(1000), message.reason.as_deref())),
            "sqlite.open" | "sqlite.exec" | "sqlite.run" | "sqlite.all" | "sqlite.close" => self.sqlite(message),
            "secret.get" | "secret.set" | "secret.delete" => self.secret(message),
            "kv.get" | "kv.set" | "kv.delete" => self.key_value(&message),
            "log" => self.log(message.level.as_deref().unwrap_or("info"), message.message.as_deref().unwrap_or("")),
            op => self.refuse(id, "invalid", &format!("The host has no handler for {op}")),
        }
    }

    /// A dev reload: the old core's timers, sockets and databases end, while its thread is stopped.
    pub(crate) fn stop_io(&self) {
        for (_, source) in self.shared.io.timers.lock().unwrap().drain() {
            source.remove();
        }
        self.shared.io.databases.lock().unwrap().clear();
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

    fn refuse_grant(&self, id: i64, kind: &str, value: &str) {
        self.refuse(id, "refused", &format!("The core needs the grant \"{kind} {value}\": add it to the grants its entry file exports"));
    }

    fn settle_io<E: std::fmt::Display>(&self, id: i64, result: Result<String, E>) {
        match result {
            Ok(value) => self.answer(id, true, &value, false),
            Err(error) => self.refuse(id, "error", &error.to_string()),
        }
    }

    /// A timer on the main loop. One of 0 ms is `scheduler.yield()`, answered after what's already in the inbox.
    fn start_timer(&self, id: i64, ms: f64) {
        if ms <= 0.0 {
            return self.answer(id, true, "", false);
        }
        let engine = self.clone();
        let key = (self.generation, id);
        // Held while the source is added, so a timer that fires at once still finds itself.
        let mut timers = self.shared.io.timers.lock().unwrap();
        let source = glib::timeout_add_once(Duration::from_micros((ms * 1000.0) as u64), move || {
            if engine.shared.io.timers.lock().unwrap().remove(&key).is_some() {
                engine.answer(id, true, "", false);
            }
        });
        timers.insert(key, source);
    }

    fn cancel_timer(&self, id: i64) {
        if let Some(source) = self.shared.io.timers.lock().unwrap().remove(&(self.generation, id)) {
            source.remove();
        }
    }

    fn fetch(&self, mut message: Outgoing) {
        let given = message.url.take().unwrap_or_default();
        let Ok(address) = glib::Uri::parse(&given, glib::UriFlags::ENCODED).map(|uri| uri.to_str().to_string()) else {
            return self.refuse(message.id, "invalid", &format!("{given} isn't a URL"));
        };
        if !self.shared.grants.allows_url("net.fetch", &address) {
            return self.refuse_grant(message.id, "net.fetch", &origin(&address));
        }
        let engine = self.clone();
        on_main(move || {
            glib::spawn_future_local(async move { engine.fetch_on_main(address, message).await });
        });
    }

    async fn fetch_on_main(self, address: String, message: Outgoing) {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Fetched<'a> {
            status: i32,
            status_text: String,
            url: String,
            headers: Vec<(String, String)>,
            body: Cow<'a, str>,
        }
        let id = message.id;
        let Some(request) = soup_message(message.method.as_deref().unwrap_or("GET"), &address, &message.headers) else {
            return self.refuse(id, "invalid", &format!("{address} isn't a URL"));
        };
        if let Some(body) = &message.body {
            request.set_request_body_from_bytes(None, Some(&glib::Bytes::from(body.as_bytes())));
        }
        match session(&self).send_and_read_future(&request, glib::Priority::DEFAULT).await {
            Ok(bytes) => {
                let mut headers = Vec::new();
                if let Some(received) = request.response_headers() {
                    received.foreach(|name, value| headers.push((name.to_string(), value.to_string())));
                }
                let fetched = Fetched {
                    status: request.status().into_glib(),
                    status_text: request.reason_phrase().map(String::from).unwrap_or_default(),
                    url: request.uri().map_or(address, |uri| uri.to_str().into()),
                    headers,
                    body: String::from_utf8_lossy(&bytes),
                };
                self.answer(id, true, &encode(&fetched), false);
            }
            Err(error) => self.refuse(id, failure_code(&error), error.message()),
        }
    }

    fn open_socket(&self, mut message: Outgoing) {
        let given = message.url.take().unwrap_or_default();
        let Ok(address) = glib::Uri::parse(&given, glib::UriFlags::ENCODED).map(|uri| uri.to_str().to_string()) else {
            return self.refuse(message.id, "invalid", &format!("{given} isn't a URL"));
        };
        if !self.shared.grants.allows_url("net.websocket", &address) {
            return self.refuse_grant(message.id, "net.websocket", &origin(&address));
        }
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

    fn on_socket(&self, id: Option<i64>, work: impl FnOnce(&soup::WebsocketConnection) + Send + 'static) {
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

    fn sqlite(&self, message: Outgoing) {
        let id = message.id;
        let result = match message.op.as_str() {
            "sqlite.open" => {
                let path = message.path.as_deref().unwrap_or("");
                if !self.shared.grants.allows("sqlite.open", path) {
                    return self.refuse_grant(id, "sqlite.open", path);
                }
                self.app_file(path).and_then(|file| rusqlite::Connection::open(file).map_err(|error| error.to_string())).map(|db| {
                    self.shared.io.databases.lock().unwrap().insert(id, db);
                    id.to_string()
                })
            }
            "sqlite.close" => {
                self.shared.io.databases.lock().unwrap().remove(&message.db.unwrap_or(0));
                Ok("null".into())
            }
            _ => self.query(message),
        };
        self.settle_io(id, result);
    }

    fn query(&self, message: Outgoing) -> Result<String, String> {
        let text = |error: rusqlite::Error| error.to_string();
        let databases = self.shared.io.databases.lock().unwrap();
        let db = databases.get(&message.db.unwrap_or(0)).ok_or("The database is closed")?;
        let sql = message.sql.as_deref().unwrap_or("");
        if message.op == "sqlite.exec" {
            db.execute_batch(sql).map_err(text)?;
            return Ok("null".into());
        }
        let mut statement = db.prepare_cached(sql).map_err(text)?;
        let names: Vec<String> = statement.column_names().into_iter().map(String::from).collect();
        let mut rows = statement.query(rusqlite::params_from_iter(message.params.into_iter().map(sql_value))).map_err(text)?;
        let all = message.op == "sqlite.all";
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(text)? {
            if !all {
                continue;
            }
            let mut object = serde_json::Map::with_capacity(names.len());
            for (index, name) in names.iter().enumerate() {
                let value = match row.get_ref(index).map_err(text)? {
                    ValueRef::Null => serde_json::Value::Null,
                    ValueRef::Integer(number) => number.into(),
                    ValueRef::Real(number) => number.into(),
                    ValueRef::Text(bytes) | ValueRef::Blob(bytes) => String::from_utf8_lossy(bytes).into(),
                };
                object.insert(name.clone(), value);
            }
            result.push(object);
        }
        drop(rows);
        if all {
            return Ok(encode(&result));
        }
        Ok(format!(r#"{{"changes":{},"lastInsertRowid":{}}}"#, db.changes(), db.last_insert_rowid()))
    }

    /// An `app:/` path's file in the app's storage, with its folder made.
    fn app_file(&self, path: &str) -> Result<PathBuf, String> {
        let relative = path.strip_prefix("app:/").ok_or_else(|| format!("{path} must start with app:/"))?;
        if relative.split('/').any(|part| matches!(part, "" | "." | "..")) {
            return Err(format!("{path} isn't a file in the app's storage"));
        }
        let file = self.shared.folder.join(relative);
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        }
        Ok(file)
    }

    /// Secrets, in the Secret Service through oo7, on the main loop.
    fn secret(&self, mut message: Outgoing) {
        let name = message.name.take().unwrap_or_default();
        if !self.shared.grants.allows("secret.keep", &name) {
            return self.refuse_grant(message.id, "secret.keep", &name);
        }
        let engine = self.clone();
        on_main(move || {
            glib::spawn_future_local(async move {
                let result = engine.keep_secret(&message.op, &name, message.value.as_deref().unwrap_or("")).await;
                engine.settle_io(message.id, result);
            });
        });
    }

    async fn keep_secret(&self, op: &str, name: &str, value: &str) -> oo7::Result<String> {
        let service = format!("tscore.{}", self.shared.name);
        let attributes = HashMap::from([("service", service.as_str()), ("account", name)]);
        let keyring = keyring().await?;
        keyring.unlock().await?;
        match op {
            "secret.get" => match keyring.search_items(&attributes).await?.first() {
                Some(item) => Ok(encode(&String::from_utf8_lossy(&item.secret().await?))),
                None => Ok("null".into()),
            },
            "secret.set" => keyring.create_item(&format!("{service} {name}"), &attributes, value.as_bytes(), true).await.map(|_| "null".into()),
            _ => keyring.delete(&attributes).await.map(|_| "null".into()),
        }
    }

    /// Key-value files, one per key, on the core's thread.
    fn key_value(&self, message: &Outgoing) {
        use std::io::ErrorKind::NotFound;
        let mut key = String::new();
        for byte in message.name.as_deref().unwrap_or("").bytes() {
            if byte.is_ascii_alphanumeric() {
                key.push(byte as char);
            } else {
                let _ = write!(key, "%{byte:02X}");
            }
        }
        let folder = self.shared.folder.join("kv");
        let file = folder.join(&key);
        let result = match message.op.as_str() {
            "kv.get" => match std::fs::read_to_string(&file) {
                Ok(text) => Ok(encode(&text)),
                Err(error) if error.kind() == NotFound => Ok("null".into()),
                Err(error) => Err(error),
            },
            "kv.set" => {
                let next = folder.join(key + ".new");
                std::fs::create_dir_all(&folder)
                    .and_then(|()| std::fs::write(&next, message.value.as_deref().unwrap_or("")))
                    .and_then(|()| std::fs::rename(&next, &file))
                    .map(|()| "null".into())
            }
            _ => match std::fs::remove_file(&file) {
                Err(error) if error.kind() != NotFound => Err(error),
                _ => Ok("null".into()),
            },
        };
        self.settle_io(message.id, result);
    }
}

fn on_main(work: impl FnOnce() + Send + 'static) {
    glib::MainContext::default().invoke(work);
}

/// The app's session, made once on the main loop.
fn session(engine: &Engine) -> soup::Session {
    SESSION.with_borrow_mut(|session| session.get_or_insert_with(engine.shared.handlers.session).clone())
}

/// The Secret Service connection, made once on the main loop and kept once it works.
async fn keyring() -> oo7::Result<Rc<oo7::Keyring>> {
    if let Some(keyring) = KEYRING.with_borrow(Clone::clone) {
        return Ok(keyring);
    }
    let keyring = Rc::new(oo7::Keyring::new().await?);
    Ok(KEYRING.with_borrow_mut(|kept| kept.get_or_insert(keyring).clone()))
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

fn failure_code(error: &glib::Error) -> &'static str {
    if error.matches(gio::IOErrorEnum::TimedOut) {
        "timeout"
    } else if error.matches(gio::ResolverError::NotFound)
        || error.matches(gio::ResolverError::TemporaryFailure)
        || error.matches(gio::IOErrorEnum::ConnectionRefused)
        || error.matches(gio::IOErrorEnum::NetworkUnreachable)
        || error.matches(gio::IOErrorEnum::HostUnreachable)
    {
        "offline"
    } else {
        "error"
    }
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

fn sql_value(value: serde_json::Value) -> SqlValue {
    match value {
        serde_json::Value::Null => SqlValue::Null,
        serde_json::Value::Bool(flag) => SqlValue::Integer(flag.into()),
        serde_json::Value::Number(number) => number.as_i64().map_or_else(|| SqlValue::Real(number.as_f64().unwrap_or(0.0)), SqlValue::Integer),
        serde_json::Value::String(text) => SqlValue::Text(text),
        other => SqlValue::Text(other.to_string()),
    }
}
