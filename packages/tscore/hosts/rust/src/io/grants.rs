use std::collections::HashSet;

/// The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.
pub(crate) struct Grants(HashSet<String>);

impl Grants {
    pub(crate) fn new(lines: &[&str]) -> Self {
        Grants(lines.iter().map(|line| line.to_string()).collect())
    }

    /// A URL grant covers that URL, the paths under it, and its query strings, never a path that climbs out with `..`.
    pub(crate) fn allows_url(&self, kind: &str, url: &str) -> bool {
        let path = url.split(['?', '#']).next().unwrap_or_default().to_ascii_lowercase().replace("%2e", ".").replace("%2f", "/").replace("%5c", "/").replace('\\', "/");
        if path.split('/').skip(3).any(|part| matches!(part.split(';').next(), Some("." | ".."))) {
            return false;
        }
        self.0.iter().filter_map(|line| line.strip_prefix(kind)?.strip_prefix(' ')).any(|prefix| {
            url.strip_prefix(prefix).is_some_and(|rest| rest.is_empty() || prefix.ends_with('/') || rest.starts_with(['/', '?']))
        })
    }

    /// A folder grant (`files.keep app:/photos`) covers that folder and every path under it.
    pub(crate) fn allows_folder(&self, kind: &str, path: &str) -> bool {
        self.0.iter().filter_map(|line| line.strip_prefix(kind)?.strip_prefix(' ')).any(|folder| {
            path.strip_prefix(folder.strip_suffix('/').unwrap_or(folder)).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
    }

    pub(crate) fn allows(&self, kind: &str, value: &str) -> bool {
        self.0.contains(&format!("{kind} {value}"))
    }
}
