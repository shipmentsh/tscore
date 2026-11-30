//! Debug builds run the core in `tscore dev` while it's running, and the compiled one when it isn't as the app starts.

#[cfg(debug_assertions)]
mod control;
mod dev_core;
mod follow;
mod reload;

use std::io::Write;
use std::net::TcpStream;

use crate::CoreLibrary;

/// Where to find `tscore dev`, and the exports this build was made with, which the core there must have. The generated
/// Rust fills it in; apps don't.
pub struct Dev {
    /// The app's `.tscore/reload` folder.
    pub folder: &'static str,
    /// Each export's name and digest.
    pub api: &'static [(&'static str, &'static str)],
}

/// What the core's thread hands its messages to.
pub(crate) enum Core {
    Compiled(CoreLibrary),
    Dev(DevWriter),
}

/// The end of a dev core's connection that messages go to.
pub(crate) struct DevWriter(TcpStream);

impl DevWriter {
    /// When it can't be written, reading ends too, and the next core is told again.
    pub(crate) fn receive(&mut self, message: &[u8]) {
        let _ = self.0.write_all(&[message, b"\n"].concat());
    }
}
