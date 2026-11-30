use std::path::PathBuf;

use rusqlite::types::{Value as SqlValue, ValueRef};

use crate::encode;
use crate::engine::{Engine, Outgoing};

impl Engine {
    pub(super) fn sqlite(&self, message: Outgoing) {
        let id = message.id;
        let result = match message.op.as_str() {
            "sqlite.open" => {
                let path = message.path.as_deref().unwrap_or("");
                if !self.shared.grants.allows("sqlite.open", path) {
                    return self.refuse_grant(id, "sqlite.open", path);
                }
                self.app_file(path).and_then(|file| rusqlite::Connection::open(file).map_err(|error| error.to_string())).map(|db| {
                    self.shared.io.databases.lock().unwrap().insert(id, db);
                    id.to_string()
                })
            }
            "sqlite.close" => {
                self.shared.io.databases.lock().unwrap().remove(&message.db.unwrap_or(0));
                Ok("null".into())
            }
            _ => self.query(message),
        };
        self.settle_io(id, result);
    }

    fn query(&self, message: Outgoing) -> Result<String, String> {
        let text = |error: rusqlite::Error| error.to_string();
        let databases = self.shared.io.databases.lock().unwrap();
        let db = databases.get(&message.db.unwrap_or(0)).ok_or("The database is closed")?;
        let sql = message.sql.as_deref().unwrap_or("");
        if message.op == "sqlite.exec" {
            db.execute_batch(sql).map_err(text)?;
            return Ok("null".into());
        }
        let mut statement = db.prepare_cached(sql).map_err(text)?;
        let names: Vec<String> = statement.column_names().into_iter().map(String::from).collect();
        let mut rows = statement.query(rusqlite::params_from_iter(message.params.into_iter().map(sql_value))).map_err(text)?;
        let all = message.op == "sqlite.all";
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(text)? {
            if all {
                result.push(object(&names, row).map_err(text)?);
            }
        }
        drop(rows);
        if all {
            return Ok(encode(&result));
        }
        Ok(format!(r#"{{"changes":{},"lastInsertRowid":{}}}"#, db.changes(), db.last_insert_rowid()))
    }

    /// An `app:/` path's file in the app's storage, with its folder made.
    fn app_file(&self, path: &str) -> Result<PathBuf, String> {
        let relative = path.strip_prefix("app:/").ok_or_else(|| format!("{path} must start with app:/"))?;
        if relative.split('/').any(|part| matches!(part, "" | "." | "..")) {
            return Err(format!("{path} isn't a file in the app's storage"));
        }
        let file = self.shared.folder.join(relative);
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        }
        Ok(file)
    }
}

/// A row as a JSON object, by column name.
fn object(names: &[String], row: &rusqlite::Row) -> rusqlite::Result<serde_json::Map<String, serde_json::Value>> {
    let mut object = serde_json::Map::with_capacity(names.len());
    for (index, name) in names.iter().enumerate() {
        let value = match row.get_ref(index)? {
            ValueRef::Null => serde_json::Value::Null,
            ValueRef::Integer(number) => number.into(),
            ValueRef::Real(number) => number.into(),
            ValueRef::Text(bytes) | ValueRef::Blob(bytes) => String::from_utf8_lossy(bytes).into(),
        };
        object.insert(name.clone(), value);
    }
    Ok(object)
}

fn sql_value(value: serde_json::Value) -> SqlValue {
    match value {
        serde_json::Value::Null => SqlValue::Null,
        serde_json::Value::Bool(flag) => SqlValue::Integer(flag.into()),
        serde_json::Value::Number(number) => number.as_i64().map_or_else(|| SqlValue::Real(number.as_f64().unwrap_or(0.0)), SqlValue::Integer),
        serde_json::Value::String(text) => SqlValue::Text(text),
        other => SqlValue::Text(other.to_string()),
    }
}
