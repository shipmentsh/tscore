use std::fmt::Write;
use std::io::ErrorKind::NotFound;

use super::write_atomically;
use crate::encode;
use crate::engine::{Engine, Outgoing};

impl Engine {
    /// Key-value files, one per key, on the core's thread.
    pub(super) fn key_value(&self, message: &Outgoing) {
        let key = file_name(message.name.as_deref().unwrap_or(""));
        let folder = self.shared.folder.join("kv");
        let file = folder.join(&key);
        let result = match message.op.as_str() {
            "kv.get" => match std::fs::read_to_string(&file) {
                Ok(text) => Ok(encode(&text)),
                Err(error) if error.kind() == NotFound => Ok("null".into()),
                Err(error) => Err(error),
            },
            "kv.set" => write_atomically(&folder, &key, message.value.as_deref().unwrap_or("")).map(|()| "null".into()),
            _ => match std::fs::remove_file(&file) {
                Err(error) if error.kind() != NotFound => Err(error),
                _ => Ok("null".into()),
            },
        };
        self.settle_io(message.id, result);
    }
}

/// A key as a file name: letters and digits as they are, every other byte as %XX.
fn file_name(key: &str) -> String {
    let mut name = String::new();
    for byte in key.bytes() {
        if byte.is_ascii_alphanumeric() {
            name.push(byte as char);
        } else {
            let _ = write!(name, "%{byte:02X}");
        }
    }
    name
}
