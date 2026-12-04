use std::path::PathBuf;
use std::sync::OnceLock;

use gio::prelude::*;

/// What the app can hand the core's I/O.
pub struct Handlers {
    /// Makes the session fetch and WebSocket use, on the main loop, such as one with a proxy or logging.
    pub session: fn() -> soup::Session,
    /// Where `app:/` paths, key-value files and kept values live, in `tscore/<core>`. Defaults to the app's own folder in
    /// the user's data folder.
    pub storage: PathBuf,
    /// The app's version, which the core reads as `system.appVersion`, such as `env!("CARGO_PKG_VERSION")`.
    pub app_version: String,
}

impl Default for Handlers {
    fn default() -> Self {
        Handlers { session: soup::Session::new, storage: glib::user_data_dir().join(app_id()), app_version: String::new() }
    }
}

/// The app's own id, so apps whose cores share a name never share storage or secrets: the default `GApplication`'s id,
/// else the program's name. The first ask decides it.
pub(crate) fn app_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| {
        let id = gio::Application::default().and_then(|app| app.application_id()).or_else(glib::prgname);
        id.map(String::from)
            .or_else(|| std::env::current_exe().ok()?.file_name()?.to_str().map(String::from))
            .unwrap_or_else(|| "app".into())
    })
}
