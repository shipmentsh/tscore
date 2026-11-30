use gio::prelude::*;

use super::Engine;

impl Engine {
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
