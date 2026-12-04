use std::fmt::Write;
use std::io::ErrorKind::NotFound;
use std::path::Path;

use super::files::sort_by_code_unit;
use super::write_atomically;
use crate::encode;
use crate::engine::{Engine, Outgoing};

impl Engine {
    /// Key-value files, one per key, on the core's thread.
    pub(super) fn key_value(&self, message: &Outgoing) {
        let key = message.name.as_deref().unwrap_or("");
        let name = file_name(key);
        let folder = self.shared.folder.join("kv");
        let file = folder.join(&name);
        let result = match message.op.as_str() {
            "kv.get" => match std::fs::read(&file) {
                Ok(content) => Ok(encode(&String::from_utf8_lossy(value_of(&name, &content)))),
                Err(error) if error.kind() == NotFound => Ok("null".into()),
                Err(error) => Err(error),
            },
            "kv.keys" => keys(&folder).map(|keys| encode(&keys)),
            "kv.set" => write_atomically(&folder, &name, content(key, &name, message.value.as_deref().unwrap_or(""))).map(|()| "null".into()),
            _ => match std::fs::remove_file(&file) {
                Err(error) if error.kind() != NotFound => Err(error),
                _ => Ok("null".into()),
            },
        };
        self.settle_io(message.id, result);
    }
}

/// Every host's file name for a name: `k` and its UTF-8 in hex, or `h` and its SHA-256 when that's longer than 200.
fn file_name(key: &str) -> String {
    let mut name = String::from("k");
    for byte in key.bytes() {
        let _ = write!(name, "{byte:02x}");
    }
    if name.len() <= 200 {
        return name;
    }
    format!("h{}", glib::compute_checksum_for_data(glib::ChecksumType::Sha256, key.as_bytes()).unwrap_or_default())
}

/// An `h` file starts with the name: its UTF-8 length, a newline and its bytes.
fn content(key: &str, name: &str, value: &str) -> Vec<u8> {
    if name.starts_with('k') {
        return value.as_bytes().to_vec();
    }
    [format!("{}\n", key.len()).as_bytes(), key.as_bytes(), value.as_bytes()].concat()
}

fn value_of<'a>(name: &str, content: &'a [u8]) -> &'a [u8] {
    if name.starts_with('k') {
        return content;
    }
    header(content).map_or(&[][..], |(_, end)| &content[end..])
}

/// Where an `h` file's name starts and ends.
fn header(content: &[u8]) -> Option<(usize, usize)> {
    let line = content.iter().position(|&byte| byte == b'\n')?;
    let length: usize = std::str::from_utf8(&content[..line]).ok()?.parse().ok()?;
    let end = (line + 1).checked_add(length).filter(|&end| end <= content.len())?;
    Some((line + 1, end))
}

/// Every key with a file, from the `k` file names and the `h` files' first lines; every other file, such as a `.new#`
/// write still in progress, is skipped.
fn keys(folder: &Path) -> std::io::Result<Vec<String>> {
    let entries = match std::fs::read_dir(folder) {
        Err(error) if error.kind() == NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut keys = Vec::new();
    for entry in entries {
        let entry = entry?;
        keys.extend(entry.file_name().to_str().and_then(|name| key_of(&entry.path(), name)));
    }
    sort_by_code_unit(&mut keys);
    Ok(keys)
}

/// A file's key, or `None` when it isn't a key's file.
fn key_of(file: &Path, name: &str) -> Option<String> {
    let lower_hex = |hex: &str| hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    if let Some(hex) = name.strip_prefix('k').filter(|hex| hex.len() % 2 == 0 && lower_hex(hex)) {
        let bytes = (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16)).collect::<Result<Vec<_>, _>>().ok()?;
        return String::from_utf8(bytes).ok();
    }
    name.strip_prefix('h').filter(|hex| hex.len() == 64 && lower_hex(hex))?;
    let content = std::fs::read(file).ok()?;
    let (start, end) = header(&content)?;
    String::from_utf8(content[start..end].to_vec()).ok()
}
