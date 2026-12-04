use std::io::{BufRead, Write};
use std::net::{TcpListener, TcpStream};

use crate::{Engine, encode};

impl Engine {
    /// Debug builds: `tscore state` and `tscore call` reach the core on a loopback port its name gives, as on the Mac.
    pub(crate) fn serve_control(&self) {
        let hash = self.shared.name.bytes().fold(2166136261u32, |hash, byte| (hash ^ byte as u32).wrapping_mul(16777619));
        let listener = match TcpListener::bind(("127.0.0.1", (47000 + hash % 2000) as u16)) {
            Ok(listener) => listener,
            Err(error) => return self.log("info", &format!("tscore state is off: {error}")),
        };
        let engine = self.clone();
        let _ = std::thread::Builder::new().name(format!("{} control", self.shared.name)).spawn(move || {
            for connection in listener.incoming().flatten() {
                let engine = engine.clone();
                std::thread::spawn(move || engine.answer_control(connection));
            }
        });
    }

    /// Reads one line and hands it to the core, which checks its token and makes the call; answers with one JSON line.
    fn answer_control(&self, connection: TcpStream) {
        let mut line = String::new();
        if std::io::BufReader::new(&connection).read_line(&mut line).is_err() {
            return;
        }
        let args = encode(&[line.trim_end_matches(['\r', '\n'])]);
        let reply = match self.post_call("tscore.control", &args, 0).recv_blocking() {
            Ok(Ok(value)) => serde_json::json!({ "ok": true, "value": value }),
            Ok(Err(error)) => serde_json::json!({ "ok": false, "code": error.code, "message": error.message }),
            Err(_) => serde_json::json!({ "ok": false, "code": "invalid", "message": "the core stopped" }),
        };
        let _ = writeln!(&connection, "{reply}");
    }
}
