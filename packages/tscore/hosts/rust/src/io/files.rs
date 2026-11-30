use std::path::Path;

/// Writes a file in `folder`, made if it's missing, through a `.new` file, so a reader never sees half of it.
pub(crate) fn write_atomically(folder: &Path, name: &str, value: &str) -> std::io::Result<()> {
    let next = folder.join(format!("{name}.new"));
    std::fs::create_dir_all(folder).and_then(|()| std::fs::write(&next, value)).and_then(|()| std::fs::rename(&next, folder.join(name)))
}
