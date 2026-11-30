use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::TcpStream;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Deserialize;

use super::{Dev, DevWriter};
use crate::Engine;

/// A core running in tscore dev: a loopback socket carrying JSON lines both ways, a blank line ending each of the core's
/// turns. It ends when tscore dev has another to take its place, or stops.
pub(super) struct DevCore {
    pub(super) writer: DevWriter,
    pub(super) reader: BufReader<TcpStream>,
}

impl DevCore {
    /// Connects, when tscore dev is running and takes this app. With `within`, only when its core is ready by then.
    pub(super) fn attach(engine: &Engine, dev: &Dev, within: Option<Duration>) -> Option<DevCore> {
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Answer {
            attached: bool,
            refused: Option<String>,
        }
        static ID: OnceLock<String> = OnceLock::new();
        static REFUSAL: Mutex<Option<String>> = Mutex::new(None);
        let found = std::fs::read_to_string(Path::new(dev.folder).join("dev")).ok()?;
        let port: u16 = found.split(' ').next()?.parse().ok()?;
        let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
        stream.set_nodelay(true).ok()?;
        let app = serde_json::json!({
            "id": ID.get_or_init(|| glib::uuid_string_random().into()),
            "folder": dev.folder,
            "api": dev.api.iter().copied().collect::<std::collections::BTreeMap<_, _>>(),
            "platform": "linux",
            "device": "Linux",
            "app": std::env::current_exe().unwrap_or_default(),
        });
        writeln!(stream, "{}", serde_json::json!({ "attach": app })).ok()?;
        stream.set_read_timeout(within).ok()?;
        let mut reader = BufReader::new(stream.try_clone().ok()?);
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        stream.set_read_timeout(None).ok()?;
        let answer: Answer = serde_json::from_str(&line).unwrap_or_default();
        let mut refusal = REFUSAL.lock().unwrap();
        if let Some(refused) = answer.refused.as_ref().filter(|_| answer.refused != *refusal) {
            engine.log("error", &format!("tscore dev: {refused}"));
        }
        *refusal = answer.refused;
        answer.attached.then_some(DevCore { writer: DevWriter(stream), reader })
    }

    /// Gives each turn's lines until the core goes.
    pub(super) fn read(mut reader: BufReader<TcpStream>, mut turn: impl FnMut(Vec<String>)) {
        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => return,
                Ok(_) if line == "\n" => turn(std::mem::take(&mut lines)),
                Ok(_) => lines.push(line),
            }
        }
    }
}
