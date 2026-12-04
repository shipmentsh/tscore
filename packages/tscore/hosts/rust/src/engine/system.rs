use gio::prelude::*;

use super::Engine;
use crate::encode;

impl Engine {
    /// Tells the core what it runs on: the platform, the app's version, the locale and the time zone. A process keeps the
    /// locale it started with, so only the time zone is watched.
    pub(crate) fn tell_system(&self) {
        let message = self.system_message(&time_zone());
        let mut told = self.told();
        told.system = Some(message.clone());
        told.add(message);
        self.shared.ready.notify_one();
    }

    fn system_message(&self, zone: &str) -> String {
        let version = encode(&self.shared.handlers.app_version);
        format!(r#"{{"id":-1,"platform":"linux","appVersion":{version},"locale":{},"timeZone":{}}}"#, encode(&locale()), encode(zone))
    }

    /// Tells the core when the person changes the time zone, which replaces the /etc/localtime link. A zone set in `TZ`
    /// stays for the process.
    pub(crate) fn watch_time_zone(&self) {
        if std::env::var("TZ").is_ok_and(|zone| !zone.is_empty()) {
            return;
        }
        let Ok(monitor) = gio::File::for_path("/etc/localtime").monitor_file(gio::FileMonitorFlags::WATCH_MOVES, gio::Cancellable::NONE) else {
            return;
        };
        let engine = self.clone();
        let last = std::cell::RefCell::new(time_zone());
        monitor.connect_changed(move |_, _, _, _| {
            let zone = time_zone();
            if zone != *last.borrow() {
                engine.tell_time_zone(&zone);
                last.replace(zone);
            }
        });
        // The monitor stops when it's dropped, and it watches for as long as the app runs.
        std::mem::forget(monitor);
    }

    fn tell_time_zone(&self, zone: &str) {
        let mut told = self.told();
        told.system = Some(self.system_message(zone));
        told.add(format!(r#"{{"id":-1,"timeZone":{}}}"#, encode(zone)));
        self.shared.ready.notify_one();
    }

    /// Tells the core whether the app is in front of the person: call it when the app's windows are all hidden or
    /// minimized, and when one shows again. Until then the core takes the app as active.
    pub fn set_active(&self, active: bool) {
        let mut told = self.told();
        if told.active.replace(active).unwrap_or(true) == active {
            return;
        }
        told.add(format!(r#"{{"id":-1,"active":{active}}}"#));
        self.shared.ready.notify_one();
    }

    /// Tells the core when the network goes and comes back.
    pub(crate) fn watch_network(&self) {
        let monitor = gio::NetworkMonitor::default();
        let engine = self.clone();
        self.set_online(monitor.is_network_available());
        monitor.connect_network_changed(move |_, available| engine.set_online(available));
    }

    fn set_online(&self, online: bool) {
        let mut told = self.told();
        told.online = Some(online);
        told.add(format!(r#"{{"id":-1,"online":{online}}}"#));
        self.shared.ready.notify_one();
    }
}

/// The locale messages use, as a BCP 47 tag: `en_GB.UTF-8` is `en-GB`, and `C`, `POSIX` or none is `en-US`.
fn locale() -> String {
    let given = ["LC_ALL", "LC_MESSAGES", "LANG"].into_iter().find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()));
    let tag = given.unwrap_or_default().split(['.', '@']).next().unwrap_or_default().replace('_', "-");
    let valid = tag.split('-').all(|part| !part.is_empty() && part.chars().all(|letter| letter.is_ascii_alphanumeric()));
    if valid && tag != "C" && tag != "POSIX" { tag } else { "en-US".into() }
}

/// The IANA time zone: `TZ`, or where `/etc/localtime` links to under `zoneinfo/`, or UTC.
fn time_zone() -> String {
    let named = std::env::var("TZ").ok().map(|zone| zone.rsplit_once("zoneinfo/").map_or(zone.trim_start_matches(':'), |(_, zone)| zone).to_string());
    let linked = || std::fs::read_link("/etc/localtime").ok()?.to_str()?.split_once("zoneinfo/").map(|(_, zone)| zone.to_string());
    named.filter(|zone| !zone.is_empty() && !zone.starts_with('/')).or_else(linked).unwrap_or_else(|| "UTC".into())
}
