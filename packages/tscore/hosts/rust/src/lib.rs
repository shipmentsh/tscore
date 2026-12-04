//! Runs a TypeScript core compiled by tscore under a GTK 4 app.
//!
//! The core runs on a thread of its own, and every call into it happens there. Its I/O is checked against its grants
//! and handled on GLib's main loop (fetch and WebSocket through libsoup, secrets through the Secret Service) or on the
//! core's thread (SQLite, files, key-value files). Changed states and events reach the main loop, where the Rust API that
//! `tscore cargo` writes turns them into GObject properties that notify.
#![warn(missing_docs)]

mod api;
mod dev;
mod engine;
mod io;

pub use async_channel;
pub use soup;

pub use api::{ActionStatus, CoreEvents, InputSync, NativeArguments, NativeRequest, NativeResult, decode, encode};
pub use dev::Dev;
pub use engine::{CoreError, CoreLibrary, Engine, PanicSink, Started, Value, ValueKind};
pub use io::Handlers;
