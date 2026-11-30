use std::fmt;

use serde::Deserialize;

/// An error thrown in the core, or by a native implementation: its code, name, message and TypeScript stack.
#[derive(Clone, Debug, Deserialize)]
pub struct CoreError {
    /// offline, timeout, refused, invalid, cancelled, error, or the app's own code.
    pub code: String,
    /// The JavaScript error's name, such as TypeError.
    pub name: String,
    /// What went wrong, for people.
    pub message: String,
    /// The TypeScript stack, empty for errors the host made.
    pub stack: String,
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CoreError {}

impl CoreError {
    /// For native implementations: fail a call with a code the core can tell apart, such as refused or cancelled.
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        CoreError { code: code.into(), name: "CoreError".into(), message: message.into(), stack: String::new() }
    }

    /// A value that couldn't be read or a call that couldn't be made.
    pub fn invalid(message: impl Into<String>) -> Self {
        CoreError::new("invalid", message)
    }
}
