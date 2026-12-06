use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use super::on_main;
use crate::encode;
use crate::engine::{Engine, Outgoing};

thread_local! {
    static KEYRING: RefCell<Option<Rc<oo7::Keyring>>> = const { RefCell::new(None) };
}

impl Engine {
    /// Secrets, in the Secret Service through oo7, on the main loop.
    pub(super) fn secret(&self, mut message: Outgoing) {
        let name = message.name.take().unwrap_or_default();
        if !self.shared.grants.allows("secret.keep", &name) {
            return self.refuse_grant(message.id, "secret.keep", &name);
        }
        let engine = self.clone();
        on_main(move || {
            glib::spawn_future_local(async move {
                let result = engine.keep_secret(&message.op, &name, message.value.as_deref().unwrap_or("")).await;
                engine.settle_io(message.id, result.map_err(described));
            });
        });
    }

    async fn keep_secret(&self, op: &str, name: &str, value: &str) -> oo7::Result<String> {
        let service = format!("{}/tscore/{}", super::handlers::app_id(), self.shared.name);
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
}

/// How a call failed: saying so when nothing on the session bus answers as the Secret Service.
fn described(error: oo7::Error) -> String {
    use oo7::dbus::{Error, ServiceError};
    use oo7::zbus::{fdo, Error as Bus};
    let no_service = match &error {
        oo7::Error::DBus(Error::ZBus(bus) | Error::Service(ServiceError::ZBus(bus))) => match bus {
            Bus::MethodError(name, ..) => name.as_str() == "org.freedesktop.DBus.Error.ServiceUnknown",
            Bus::FDO(inner) => matches!(**inner, fdo::Error::ServiceUnknown(_)),
            _ => false,
        },
        _ => false,
    };
    if no_service { "no Secret Service is running, such as GNOME Keyring or KWallet, so secrets can't be kept".into() } else { error.to_string() }
}

/// The Secret Service connection, made once on the main loop and kept once it works.
async fn keyring() -> oo7::Result<Rc<oo7::Keyring>> {
    if let Some(keyring) = KEYRING.with_borrow(Clone::clone) {
        return Ok(keyring);
    }
    let keyring = Rc::new(oo7::Keyring::new().await?);
    Ok(KEYRING.with_borrow_mut(|kept| kept.get_or_insert(keyring).clone()))
}
