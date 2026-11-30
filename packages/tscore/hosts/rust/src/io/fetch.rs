use std::borrow::Cow;

use glib::translate::IntoGlib;
use soup::prelude::*;

use super::{on_main, session, soup_message};
use crate::encode;
use crate::engine::{Engine, Outgoing};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Fetched<'a> {
    status: i32,
    status_text: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Cow<'a, str>,
}

impl Engine {
    pub(super) fn fetch(&self, mut message: Outgoing) {
        let Some(address) = self.granted_url("net.fetch", &mut message) else { return };
        let engine = self.clone();
        on_main(move || {
            glib::spawn_future_local(async move { engine.fetch_on_main(address, message).await });
        });
    }

    async fn fetch_on_main(self, address: String, message: Outgoing) {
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
