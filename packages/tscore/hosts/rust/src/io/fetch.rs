use std::cell::RefCell;
use std::collections::HashMap;

use glib::translate::IntoGlib;
use soup::prelude::*;

use super::{on_main, origin, session, soup_message};
use crate::encode;
use crate::engine::{Engine, Outgoing};

thread_local! {
    static FETCHES: RefCell<HashMap<(u32, i64), glib::JoinHandle<()>>> = RefCell::new(HashMap::new());
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Fetched {
    status: i32,
    status_text: String,
    url: String,
    headers: Vec<(String, String)>,
    /// The body as text, or as base64 in `bytes` when it isn't UTF-8.
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<String>,
}

impl Engine {
    pub(super) fn fetch(&self, mut message: Outgoing) {
        let Some(address) = self.granted_url("net.fetch", &mut message) else { return };
        let engine = self.clone();
        let key = (self.generation, message.id);
        on_main(move || {
            // Recorded before the future first runs, so a cancel right after always finds it.
            let fetch = glib::spawn_future_local(async move {
                engine.fetch_on_main(address, message).await;
                FETCHES.with_borrow_mut(|fetches| fetches.remove(&key));
            });
            FETCHES.with_borrow_mut(|fetches| fetches.insert(key, fetch));
        });
    }

    /// Drops the fetch's future, which cancels its request; it answers no one.
    pub(super) fn cancel_fetch(&self, target: i64) {
        let key = (self.generation, target);
        on_main(move || {
            if let Some(fetch) = FETCHES.with_borrow_mut(|fetches| fetches.remove(&key)) {
                fetch.abort();
            }
        });
    }

    pub(super) fn cancel_old_fetches(&self) {
        let running = self.generation;
        on_main(move || {
            let stale: Vec<_> = FETCHES.with_borrow_mut(|fetches| fetches.extract_if(|(generation, _), _| *generation != running).collect());
            for (_, fetch) in stale {
                fetch.abort();
            }
        });
    }

    /// Follows redirects itself, not libsoup, so each hop is checked against the grants. As fetch does, 301 and 302 after a
    /// POST, and 303 after anything but GET or HEAD, become a GET without its body or body headers, and once a hop leaves
    /// the first origin, credentials stay behind.
    async fn fetch_on_main(self, mut address: String, message: Outgoing) {
        let id = message.id;
        let asked = message.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
        let mut method = asked.clone();
        let first = origin(&address);
        let mut crossed = false;
        let sent = message.bytes.as_deref().map(glib::base64_decode).or(message.body.map(String::into_bytes));
        for hops in 0.. {
            let dropped = |name: &str| {
                let name = name.to_ascii_lowercase();
                (crossed && ["authorization", "cookie", "proxy-authorization"].contains(&name.as_str()))
                    || (method != asked && ["content-type", "content-length", "content-encoding", "content-language", "content-location"].contains(&name.as_str()))
            };
            let headers: Vec<_> = message.headers.iter().filter(|(name, _)| !dropped(name)).cloned().collect();
            let Some(request) = soup_message(&method, &address, &headers) else {
                return self.refuse(id, "invalid", &format!("{address} isn't a URL"));
            };
            request.add_flags(soup::MessageFlags::NO_REDIRECT);
            if let Some(sent) = sent.as_ref().filter(|_| method == asked) {
                request.set_request_body_from_bytes(None, Some(&glib::Bytes::from_owned(sent.clone())));
            }
            let bytes = match session(&self).send_and_read_future(&request, glib::Priority::DEFAULT).await {
                Ok(bytes) => bytes,
                Err(error) => return self.refuse(id, failure_code(&error), error.message()),
            };
            let status = request.status().into_glib();
            let location = request.response_headers().and_then(|received| received.one("Location"));
            if let (301 | 302 | 303 | 307 | 308, Some(location)) = (status, location) {
                if hops == 20 {
                    return self.refuse(id, "error", "fetch followed 20 redirects and stopped");
                }
                let Ok(next) = glib::Uri::resolve_relative(Some(address.as_str()), &location, glib::UriFlags::ENCODED) else {
                    return self.refuse(id, "invalid", &format!("{location} isn't a URL"));
                };
                let Some(next) = self.checked_url(id, "net.fetch", &next) else { return };
                if (status == 303 && method != "GET" && method != "HEAD") || (status <= 302 && method == "POST") {
                    method = "GET".into();
                }
                crossed |= origin(&next) != first;
                address = next;
                continue;
            }
            let mut headers = Vec::new();
            if let Some(received) = request.response_headers() {
                received.foreach(|name, value| headers.push((name.to_string(), value.to_string())));
            }
            // As fetch decodes text: strip a leading UTF-8 byte order mark.
            let (body, bytes) = match std::str::from_utf8(&bytes) {
                Ok(text) => (Some(text.strip_prefix('\u{feff}').unwrap_or(text).to_string()), None),
                Err(_) => (None, Some(glib::base64_encode(&bytes).into())),
            };
            let fetched = Fetched { status, status_text: request.reason_phrase().map(String::from).unwrap_or_default(), url: address, headers, body, bytes };
            return self.answer(id, true, &encode(&fetched), false);
        }
    }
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
