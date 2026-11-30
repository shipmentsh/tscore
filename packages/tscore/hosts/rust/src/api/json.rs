use serde::de::DeserializeOwned;

use crate::CoreError;

/// Reads JSON from the core into a generated type, strictly.
pub fn decode<T: DeserializeOwned>(json: &str) -> Result<T, CoreError> {
    serde_json::from_str(json).map_err(|error| CoreError::invalid(format!("the core's answer couldn't be read: {error}")))
}

/// Writes a value as the JSON the core reads.
pub fn encode<T: serde::Serialize + ?Sized>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}
