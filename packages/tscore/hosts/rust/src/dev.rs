//! Debug builds run the core in `tscore dev` while it's running, and the compiled one when it isn't as the app starts.

use std::collections::HashSet;
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::TcpStream;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::Deserialize;

use crate::{CoreError, CoreLibrary, Engine, Inbound, TURN_BUDGET, encode, end, input_message};

/// Where to find `tscore dev`, and the exports this build was made with, which the core there must have. The generated
/// Rust fills it in; apps don't.
pub struct Dev {
    /// The app's `.tscore/reload` folder.
    pub folder: &'static str,
    /// Each export's name and digest.
    pub api: &'static [(&'static str, &'static str)],
}

/// What the core's thread hands its messages to.
pub(crate) enum Core {
    Compiled(CoreLibrary),
    Dev(DevWriter),
}

/// The end of a dev core's connection that messages go to.
pub(crate) struct DevWriter(TcpStream);

impl DevWriter {
    /// When it can't be written, reading ends too, and the next core is told again.
    pub(crate) fn receive(&mut self, message: &[u8]) {
        let _ = self.0.write_all(&[message, b"\n"].concat());
    }
}

/// A core running in tscore dev: a loopback socket carrying JSON lines both ways, a blank line ending each of the core's
/// turns. It ends when tscore dev has another to take its place, or stops.
struct DevCore {
    writer: DevWriter,
    reader: BufReader<TcpStream>,
}

impl DevCore {
    /// Connects, when tscore dev is running and takes this app. With `within`, only when its core is ready by then.
    fn attach(engine: &Engine, dev: &Dev, within: Option<Duration>) -> Option<DevCore> {
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Answer {
            attached: bool,
            refused: Option<String>,
        }
        static ID: OnceLock<String> = OnceLock::new();
        static REFUSAL: Mutex<Option<String>> = Mutex::new(None);
        let found = std::fs::read_to_string(Path::new(dev.folder).join("dev")).ok()?;
        let port: u16 = found.split(' ').next()?.parse().ok()?;
        let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
        stream.set_nodelay(true).ok()?;
        let app = serde_json::json!({
            "id": ID.get_or_init(|| glib::uuid_string_random().into()),
            "folder": dev.folder,
            "api": dev.api.iter().copied().collect::<std::collections::BTreeMap<_, _>>(),
            "platform": "linux",
            "device": "Linux",
            "app": std::env::current_exe().unwrap_or_default(),
        });
        writeln!(stream, "{}", serde_json::json!({ "attach": app })).ok()?;
        stream.set_read_timeout(within).ok()?;
        let mut reader = BufReader::new(stream.try_clone().ok()?);
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        stream.set_read_timeout(None).ok()?;
        let answer: Answer = serde_json::from_str(&line).unwrap_or_default();
        let mut refusal = REFUSAL.lock().unwrap();
        if let Some(refused) = answer.refused.as_ref().filter(|_| answer.refused != *refusal) {
            engine.log("error", &format!("tscore dev: {refused}"));
        }
        *refusal = answer.refused;
        answer.attached.then_some(DevCore { writer: DevWriter(stream), reader })
    }

    /// Gives each turn's lines until the core goes.
    fn read(mut reader: BufReader<TcpStream>, mut turn: impl FnMut(Vec<String>)) {
        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => return,
                Ok(_) if line == "\n" => turn(std::mem::take(&mut lines)),
                Ok(_) => lines.push(line),
            }
        }
    }
}

impl Engine {
    /// Runs the core in tscore dev while there is one. Each is a connection: when it ends, the next takes its place.
    pub(crate) fn follow_dev(mut self, library: CoreLibrary) {
        let name = format!("{} dev", self.shared.name);
        let run = move || {
            let shared = self.shared.clone();
            let Some(dev) = &shared.dev else { return };
            let mut core = DevCore::attach(&self, dev, Some(Duration::from_secs(1)));
            let mut thread = None;
            if core.is_none() {
                thread = Some(self.start_thread(Core::Compiled(library)));
            }
            loop {
                let Some(DevCore { writer, reader }) = core else {
                    std::thread::sleep(Duration::from_millis(500));
                    core = DevCore::attach(&self, dev, None);
                    continue;
                };
                self.suspend(thread);
                self.resume();
                thread = Some(self.start_thread(Core::Dev(writer)));
                DevCore::read(reader, |lines| {
                    self.told().inbox.push_back(Inbound::FromCore(lines));
                    self.shared.ready.notify_one();
                });
                self.suspend(thread.take());
                core = DevCore::attach(&self, dev, None);
                if core.is_none() {
                    self.log("info", "tscore dev stopped: waiting for it");
                }
            }
        };
        std::thread::Builder::new().name(name).spawn(run).expect("the dev thread couldn't start");
    }

    /// Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the
    /// next core.
    fn suspend(&mut self, thread: Option<JoinHandle<()>>) {
        self.generation += 1;
        self.told().generation = self.generation;
        self.shared.ready.notify_all();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
        let mut told = self.told();
        told.keep_waiting();
        let waiting: HashSet<i64> = told.inbox.iter().filter_map(|item| if let Inbound::ToCore { call, .. } = item { Some(*call) } else { None }).collect();
        self.shared.calls.lock().unwrap().retain(|id, call| {
            let kept = waiting.contains(id);
            if !kept {
                let _ = call.reply.try_send(Err(CoreError::new("reload", "The core reloaded during this call")));
            }
            kept
        });
        drop(told);
        let streams: Vec<_> = self.shared.streams.lock().unwrap().drain().collect();
        streams.into_iter().for_each(|(_, values)| end(values));
        self.stop_io();
    }

    /// Gives the next core what the last one had ahead of what's waiting: its state values, the device's news, the calls
    /// to make again and the open screen models.
    fn resume(&self) {
        let mut told = self.told();
        let mut first = vec![format!(r#"{{"id":0,"restore":{}}}"#, encode(&told.states))];
        if let Some(online) = told.online {
            first.push(format!(r#"{{"id":-1,"online":{online}}}"#));
        }
        for (function, arguments) in &told.replays {
            first.push(format!(r#"{{"id":-1,"call":{},"model":0,"args":{}}}"#, encode(function), encode(arguments)));
        }
        for (id, screen) in &told.opened {
            first.push(screen.message(*id));
            first.extend(screen.inputs.iter().map(|(name, value)| input_message(name, *id, value, 0)));
        }
        // What was posted meanwhile for an open model is in there already.
        told.keep_waiting();
        told.stand_in = false;
        for message in first.into_iter().rev() {
            told.inbox.push_front(Inbound::ToCore { message, budget: TURN_BUDGET, call: 0, kept: false });
        }
    }
}
