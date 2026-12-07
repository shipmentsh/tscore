use std::io::ErrorKind::NotFound;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, mpsc};

use crate::encode;
use crate::engine::{Engine, Outgoing};

fn file_worker() -> &'static mpsc::Sender<Box<dyn FnOnce() + Send>> {
    static WORKER: OnceLock<mpsc::Sender<Box<dyn FnOnce() + Send>>> = OnceLock::new();
    WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Box<dyn FnOnce() + Send>>();
        std::thread::Builder::new()
            .name("tscore-files".into())
            .spawn(move || {
                for job in rx {
                    job();
                }
            })
            .expect("spawn tscore-files thread");
        tx
    })
}

impl Engine {
    /// Files at `app:/` paths, serially off the core's thread, in the folders a `files.keep` grant names.
    pub(super) fn file(&self, message: Outgoing) {
        let path = message.path.as_deref().unwrap_or("");
        let file = match app_path(&self.shared.folder, path) {
            Ok(file) => file,
            Err(error) => return self.refuse(message.id, "invalid", &error),
        };
        if !self.shared.grants.allows_folder("files.keep", path) {
            let folder = match path.rsplit_once('/') {
                Some(("app:", _)) => "app:/",
                Some((folder, _)) => folder,
                None => path,
            };
            return self.refuse_grant(message.id, "files.keep", folder);
        }
        let engine = self.clone();
        let id = message.id;
        let op = message.op;
        let data = message.data;
        let _ = file_worker().send(Box::new(move || {
            // A panic answers as an error, so the worker thread lives on for every later file.
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match op.as_str() {
                "file.read" => match std::fs::read(&file) {
                    Ok(bytes) => Ok(encode(glib::base64_encode(&bytes).as_str())),
                    Err(error) if error.kind() == NotFound => Ok("null".into()),
                    Err(error) => Err(error),
                },
                "file.write" => write_file(&file, data.as_deref().unwrap_or("")),
                "file.list" => names(&file).map(|names| encode(&names)),
                _ => delete(&file),
            }))
            .unwrap_or_else(|_| Err(std::io::Error::other("The file operation failed")));
            engine.settle_io(id, result);
        }));
    }
}

/// An `app:/` path's place in the core's `files` folder, or why it isn't one.
pub(super) fn app_path(folder: &Path, path: &str) -> Result<PathBuf, String> {
    let relative = path.strip_prefix("app:/").ok_or_else(|| format!("{path} must start with app:/"))?;
    if relative.split('/').any(|part| matches!(part, "" | "." | "..") || part.contains(['\\', '\0', ':'])) {
        return Err(format!("{path} isn't a file in the app's storage"));
    }
    Ok(folder.join("files").join(relative))
}

/// What a file being written is called until it's whole, as on every host. No key's file name ends this way.
const WRITING: &str = ".new#";

/// Writes a file in `folder`, made if it's missing, through a `.new#` file, so a reader never sees half of it.
pub(crate) fn write_atomically(folder: &Path, name: &str, value: impl AsRef<[u8]>) -> std::io::Result<()> {
    let next = folder.join(format!("{name}{WRITING}"));
    std::fs::create_dir_all(folder).and_then(|()| std::fs::write(&next, value)).and_then(|()| std::fs::rename(&next, folder.join(name)))
}

fn write_file(file: &Path, data: &str) -> std::io::Result<String> {
    let (Some(folder), Some(name)) = (file.parent(), file.file_name().and_then(|name| name.to_str())) else {
        return Err(std::io::Error::other("The path names no file"));
    };
    write_atomically(folder, name, glib::base64_decode(data)).map(|()| "null".into())
}

/// The names in a folder without a write's temporary file, sorted by UTF-16 code unit as the core sorts them; none when
/// it's missing.
fn names(folder: &Path) -> std::io::Result<Vec<String>> {
    let entries = match std::fs::read_dir(folder) {
        Err(error) if error.kind() == NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut names = Vec::new();
    for entry in entries {
        let name = entry?.file_name().to_string_lossy().into_owned();
        if !name.ends_with(WRITING) {
            names.push(name);
        }
    }
    sort_by_code_unit(&mut names);
    Ok(names)
}

pub(super) fn sort_by_code_unit(names: &mut [String]) {
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// Deletes a file, or a folder and everything in it. A missing one is fine.
fn delete(file: &Path) -> std::io::Result<String> {
    let deleted = match std::fs::symlink_metadata(file) {
        Ok(metadata) if metadata.is_dir() => std::fs::remove_dir_all(file),
        Ok(_) => std::fs::remove_file(file),
        Err(error) => Err(error),
    };
    match deleted {
        Err(error) if error.kind() != NotFound => Err(error),
        _ => Ok("null".into()),
    }
}
