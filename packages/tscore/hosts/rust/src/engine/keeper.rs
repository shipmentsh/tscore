use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;

use crate::io::write_atomically;

/// The values of states marked keep, as files, so the first window can draw them before the core is ready.
pub(crate) struct Keeper {
    folder: PathBuf,
    names: HashSet<String>,
    sizes: Mutex<HashMap<String, usize>>,
    /// What was kept when the app started, read before the core's first values replace it.
    first: HashMap<String, String>,
}

const PER_VALUE: usize = 256 * 1024;
const PER_APP: usize = 1024 * 1024;

impl Keeper {
    pub(crate) fn new(folder: PathBuf, names: &[&str]) -> Self {
        let first: HashMap<String, String> = names.iter().filter_map(|name| Some((name.to_string(), std::fs::read_to_string(folder.join(name)).ok()?))).collect();
        let sizes = names.iter().map(|name| (name.to_string(), first.get(*name).map_or(0, String::len))).collect();
        Keeper { folder, names: names.iter().map(|name| name.to_string()).collect(), sizes: Mutex::new(sizes), first }
    }

    pub(crate) fn read(&self, name: &str) -> Option<&str> {
        self.first.get(name).map(String::as_str)
    }

    /// A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped.
    pub(crate) fn write(&self, name: &str, value: &str) {
        if !self.names.contains(name) {
            return;
        }
        let mut sizes = self.sizes.lock().unwrap();
        let others: usize = sizes.iter().filter(|(other, _)| *other != name).map(|(_, size)| size).sum();
        if value.len() > PER_VALUE || others + value.len() > PER_APP {
            let _ = std::fs::remove_file(self.folder.join(name));
            sizes.insert(name.to_string(), 0);
            return;
        }
        if write_atomically(&self.folder, name, value).is_ok() {
            sizes.insert(name.to_string(), value.len());
        }
    }
}
