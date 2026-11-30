use std::path::PathBuf;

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
