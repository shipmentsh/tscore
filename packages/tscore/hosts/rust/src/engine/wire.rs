use serde::Deserialize;

use crate::CoreError;

/// Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.
#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Outgoing {
    pub(crate) op: String,
    pub(crate) id: i64,
    pub(crate) value: Option<String>,
    pub(crate) name: Option<String>,
    pub(crate) model: Option<i64>,
    pub(crate) echo: Option<i64>,
    pub(crate) args: Option<String>,
    pub(crate) error: Option<CoreError>,
    pub(crate) ms: Option<f64>,
    pub(crate) target: Option<i64>,
    pub(crate) url: Option<String>,
    pub(crate) method: Option<String>,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) body: Option<String>,
    pub(crate) bytes: Option<String>,
    pub(crate) protocols: Vec<String>,
    pub(crate) socket: Option<i64>,
    pub(crate) data: Option<String>,
    pub(crate) code: Option<u16>,
    pub(crate) reason: Option<String>,
    pub(crate) path: Option<String>,
    pub(crate) db: Option<i64>,
    pub(crate) sql: Option<String>,
    pub(crate) params: Vec<serde_json::Value>,
    pub(crate) level: Option<String>,
    pub(crate) message: Option<String>,
    pub(crate) replay: bool,
    pub(crate) hash: Option<String>,
    pub(crate) key: Option<crate::io::Jwk>,
    pub(crate) public: Option<crate::io::Jwk>,
    pub(crate) signature: Option<String>,
    pub(crate) iv: Option<String>,
    #[serde(rename = "additionalData")]
    pub(crate) additional_data: Option<String>,
    pub(crate) salt: Option<String>,
    pub(crate) iterations: Option<usize>,
    pub(crate) length: Option<usize>,
    #[serde(rename = "saltLength")]
    pub(crate) salt_length: Option<i32>,
    #[serde(rename = "namedCurve")]
    pub(crate) named_curve: Option<String>,
    #[serde(rename = "modulusLength")]
    pub(crate) modulus_length: Option<u32>,
    #[serde(rename = "publicExponent")]
    pub(crate) public_exponent: Option<String>,
}
