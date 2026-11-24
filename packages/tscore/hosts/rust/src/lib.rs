//! Runs a TypeScript core compiled by tscore under a GTK 4 app.
//!
//! The core runs on a thread of its own, and every call into it happens there. Its I/O is checked against its grants
//! and handled on GLib's main loop (fetch and WebSocket through libsoup, secrets through the Secret Service) or on the
//! core's thread (SQLite, key-value files). Changed states and events reach the main loop, where the Rust API that
//! `tscore cargo` writes turns them into GObject properties that notify.
#![warn(missing_docs)]

mod dev;
mod io;
mod values;

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ffi::{c_char, c_void};
use std::fmt;
use std::mem::ManuallyDrop;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use gio::prelude::*;
use serde::Deserialize;
use serde::de::{DeserializeOwned, IgnoredAny};

pub use async_channel;
pub use dev::Dev;
pub use io::Handlers;
pub use soup;
pub use values::{ActionStatus, CoreEvents, InputSync, NativeArguments, NativeRequest, NativeResult};

use dev::Core;
use io::{Grants, Io};
use values::Keeper;

type SendFn = unsafe extern "C" fn(*mut c_void, *const u8, usize);

/// Where a core reports a panic: its context, the message, and the address it happened at.
pub type PanicSink = unsafe extern "C" fn(*mut c_void, *const u8, usize, u64);

/// A compiled core's C functions. The generated Rust fills it in; apps don't.
pub struct CoreLibrary {
    /// Runs the core's top level.
    pub init: unsafe extern "C" fn(),
    /// Runs the core's pending jobs.
    pub drain: unsafe extern "C" fn(),
    /// Hands the core one message.
    pub receive: unsafe extern "C" fn(*const u8, usize),
    /// Registers the callback the core sends its messages through.
    pub set_callback: unsafe extern "C" fn(*const c_char, Option<unsafe extern "C" fn()>, *mut c_void) -> i32,
    /// Registers where the core reports a panic.
    pub set_panic_sink: unsafe extern "C" fn(Option<PanicSink>, *mut c_void),
}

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

/// Whether a [`Value`] is a state's new value or an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueKind {
    /// A state, input or derived value changed.
    State,
    /// An event happened.
    Event,
}

/// A changed value or an event of the core or of a screen model, as JSON, with the echo of the input that made it.
#[derive(Clone, Debug)]
pub struct Value {
    /// A state or an event.
    pub kind: ValueKind,
    /// Its name in TypeScript.
    pub name: String,
    /// Its value as JSON.
    pub value: String,
    /// The seq of the input that made the change, or 0.
    pub echo: i64,
}

/// What a started core hands the generated code: its engine, the core's own values, and the native calls it makes.
pub struct Started {
    /// The running core.
    pub engine: Engine,
    /// The core's own states and events; screen models get theirs from [`Engine::open`].
    pub values: async_channel::Receiver<Value>,
    /// Calls to the app's native interfaces.
    pub natives: async_channel::Receiver<NativeRequest>,
}

/// Reads JSON from the core into a generated type, strictly.
pub fn decode<T: DeserializeOwned>(json: &str) -> Result<T, CoreError> {
    serde_json::from_str(json).map_err(|error| CoreError::invalid(format!("the core's answer couldn't be read: {error}")))
}

/// Writes a value as the JSON the core reads.
pub fn encode<T: serde::Serialize + ?Sized>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}

/// A call waiting for its reply.
struct Waiting {
    function: String,
    arguments: String,
    reply: async_channel::Sender<Result<String, CoreError>>,
}

/// What the core's thread handles next.
enum Inbound {
    /// A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.
    ToCore { message: String, budget: Duration, call: i64, kept: bool },
    /// A turn's lines from a core running in tscore dev.
    FromCore(Vec<String>),
}

/// What a core is told, behind one lock so it gets each once.
#[derive(Default)]
struct Told {
    inbox: VecDeque<Inbound>,
    /// Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped.
    generation: u32,
    /// The compiled core is a stand-in with nothing in it: the core runs in tscore dev.
    stand_in: bool,
    /// For a reloaded core: the state values the last one had.
    states: BTreeMap<String, serde_json::Value>,
    /// The last successful call of each function marked replay, in the order they were made, to make again.
    replays: Vec<(String, String)>,
    /// Open screen models with their inputs' last values, to open again.
    opened: BTreeMap<i64, Opened>,
    online: Option<bool>,
}

struct Opened {
    model: String,
    arguments: String,
    inputs: HashMap<String, String>,
}

impl Told {
    fn add(&mut self, message: String) {
        self.inbox.push_back(Inbound::ToCore { message, budget: TURN_BUDGET, call: 0, kept: false });
    }

    /// Drops what the next core is told again.
    fn keep_waiting(&mut self) {
        self.inbox.retain(|item| matches!(item, Inbound::ToCore { kept: true, .. }));
    }
}

struct Shared {
    name: String,
    /// Where the core's files live: `app:/` paths, key-value files and kept values.
    folder: PathBuf,
    grants: Grants,
    handlers: Handlers,
    told: Mutex<Told>,
    ready: Condvar,
    /// A debug build under tscore dev remembers what a reloaded core is told.
    dev: Option<Dev>,
    calls: Mutex<HashMap<i64, Waiting>>,
    last_call: AtomicI64,
    last_model: AtomicI64,
    last_seq: AtomicI64,
    listeners: Mutex<HashMap<i64, async_channel::Sender<Value>>>,
    natives: async_channel::Sender<NativeRequest>,
    streams: Mutex<HashMap<(u32, i64), async_channel::Receiver<String>>>,
    budgets: HashMap<String, Duration>,
    born: Instant,
    /// When the running turn started, in ms since `born` plus one; 0 between turns.
    turn: AtomicU64,
    keeper: Keeper,
    io: Io,
}

impl Shared {
    fn now(&self) -> u64 {
        self.born.elapsed().as_millis() as u64 + 1
    }
}

/// A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be.
const TURN_BUDGET: Duration = Duration::from_millis(100);

/// Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck.
const STUCK_AFTER: Duration = Duration::from_secs(10);

/// One running core. Clones share it.
#[derive(Clone)]
pub struct Engine {
    shared: Arc<Shared>,
    /// Which core this one's I/O and native answers are for.
    generation: u32,
}

impl Engine {
    /// Starts the core on its own thread, on the main thread, and returns what the generated code reads from it.
    pub fn start(name: &str, grants: &[&str], handlers: Handlers, library: CoreLibrary, budgets: &[(&str, u64)], kept: &[&str], dev: Option<Dev>) -> Started {
        static RUNNING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
        let fresh = RUNNING.lock().unwrap().insert(name.to_string());
        assert!(fresh, "the {name} core is already running: make one when the app starts and share it with every window");
        let (values, received) = async_channel::unbounded();
        let (natives, requests) = async_channel::unbounded();
        let folder = handlers.storage.join("tscore").join(name);
        let shared = Arc::new(Shared {
            name: name.to_string(),
            keeper: Keeper::new(folder.join("kept"), kept),
            folder,
            grants: Grants::new(grants),
            handlers,
            told: Mutex::default(),
            ready: Condvar::new(),
            dev,
            calls: Mutex::default(),
            last_call: AtomicI64::new(0),
            last_model: AtomicI64::new(0),
            last_seq: AtomicI64::new(0),
            listeners: Mutex::new(HashMap::from([(0, values)])),
            natives,
            streams: Mutex::default(),
            budgets: budgets.iter().map(|(name, ms)| (name.to_string(), Duration::from_millis(*ms))).collect(),
            born: Instant::now(),
            turn: AtomicU64::new(0),
            io: Io::default(),
        });
        let engine = Engine { shared, generation: 0 };
        if engine.shared.dev.is_some() {
            engine.clone().follow_dev(library);
        } else {
            engine.start_thread(Core::Compiled(library));
        }
        engine.watch();
        #[cfg(debug_assertions)]
        engine.serve_control();
        Started { engine, values: received, natives: requests }
    }

    /// Calls an exported function, or a screen model's action, with its arguments as a JSON array, and decodes its result.
    pub async fn call<T: DeserializeOwned>(&self, function: &str, arguments: String, model: i64) -> Result<T, CoreError> {
        let answer = self.post_call(function, &arguments, model).recv().await;
        decode(&answer.unwrap_or_else(|_| Err(CoreError::invalid("the core stopped")))?)
    }

    fn post_call(&self, function: &str, arguments: &str, model: i64) -> async_channel::Receiver<Result<String, CoreError>> {
        let id = self.shared.last_call.fetch_add(1, Relaxed) + 1;
        let (reply, answer) = async_channel::bounded(1);
        let waiting = Waiting { function: function.to_string(), arguments: arguments.to_string(), reply };
        let budget = self.shared.budgets.get(function).copied().unwrap_or(TURN_BUDGET);
        let message = format!(r#"{{"id":{id},"call":{},"model":{model},"args":{}}}"#, encode(function), encode(arguments));
        let mut told = self.told();
        self.shared.calls.lock().unwrap().insert(id, waiting);
        told.inbox.push_back(Inbound::ToCore { message, budget, call: id, kept: true });
        self.shared.ready.notify_one();
        answer
    }

    /// Opens a screen model, and gives its id and the values it sends.
    pub fn open(&self, model: &str, arguments: String) -> (i64, async_channel::Receiver<Value>) {
        let id = self.shared.last_model.fetch_add(1, Relaxed) + 1;
        let (values, received) = async_channel::unbounded();
        self.shared.listeners.lock().unwrap().insert(id, values);
        let opened = Opened { model: model.to_string(), arguments, inputs: HashMap::new() };
        let mut told = self.told();
        told.add(opened.message(id));
        if self.shared.dev.is_some() {
            told.opened.insert(id, opened);
        }
        self.shared.ready.notify_one();
        (id, received)
    }

    /// The screen closed: the core stops its model's values.
    pub fn release(&self, model: i64) {
        self.shared.listeners.lock().unwrap().remove(&model);
        let mut told = self.told();
        told.opened.remove(&model);
        told.add(format!(r#"{{"id":-1,"release":{model}}}"#));
        self.shared.ready.notify_one();
    }

    /// Sends an input's new value as JSON and gives the number its echo will carry.
    pub fn set_input(&self, name: &str, value: String, model: i64) -> i64 {
        let seq = self.shared.last_seq.fetch_add(1, Relaxed) + 1;
        let message = input_message(name, model, &value, seq);
        let mut told = self.told();
        if let Some(screen) = told.opened.get_mut(&model) {
            screen.inputs.insert(name.to_string(), value);
        }
        told.inbox.push_back(Inbound::ToCore { message, budget: TURN_BUDGET, call: 0, kept: model == 0 });
        self.shared.ready.notify_one();
        seq
    }

    /// Wakes the core for a background task, and fails as timeout if it isn't done in time.
    pub async fn run_background(&self, task: &str, within: Duration) -> Result<(), CoreError> {
        match glib::future_with_timeout(within, self.call::<IgnoredAny>("tscore.background", encode(&(task,)), 0)).await {
            Ok(result) => result.map(drop),
            Err(_) => Err(CoreError::new("timeout", format!("{task} didn't finish within {within:?}"))),
        }
    }

    /// The last value of a state marked keep, written on an earlier run, for the first window before the core is ready.
    pub fn kept<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        self.shared.keeper.read(name).and_then(|json| decode(json).ok())
    }

    /// Hands each value to the holder's receive on the main loop, while the holder lives.
    pub fn follow<T: ObjectType>(&self, holder: &T, values: async_channel::Receiver<Value>, receive: fn(&T, &Value) -> Result<(), CoreError>) {
        let weak = holder.downgrade();
        let engine = self.clone();
        glib::spawn_future_local(async move {
            while let Ok(value) = values.recv().await {
                let Some(holder) = weak.upgrade() else { break };
                if let Err(error) = receive(&holder, &value) {
                    engine.log("warn", &format!("{} couldn't be read, so it keeps its last value: {error}", value.name));
                }
            }
        });
    }

    /// Hands each native call to `handle` on the main loop, and answers the core with what it gives.
    pub fn serve<F: Future<Output = Result<NativeResult, CoreError>> + 'static>(&self, natives: async_channel::Receiver<NativeRequest>, handle: impl Fn(NativeRequest) -> F + 'static) {
        let engine = self.clone();
        glib::spawn_future_local(async move {
            while let Ok(request) = natives.recv().await {
                let (id, method) = (request.id, format!("{}.{}", request.interface, request.method));
                let engine = Engine { generation: request.generation, ..engine.clone() };
                let result = handle(request);
                glib::spawn_future_local(async move { engine.reply(id, &method, result.await).await });
            }
        });
    }

    /// Answers a native call. A stream answers until it ends or the core stops it.
    async fn reply(&self, id: i64, method: &str, result: Result<NativeResult, CoreError>) {
        match result {
            Ok(NativeResult::Value(json)) => self.answer(id, true, &json, false),
            Ok(NativeResult::None) => self.answer(id, true, "null", false),
            Ok(NativeResult::Stream(values)) => {
                if !self.is_running() {
                    values.close();
                    return;
                }
                let key = (self.generation, id);
                self.shared.streams.lock().unwrap().insert(key, values.clone());
                while let Ok(value) = values.recv().await {
                    self.answer(id, true, &value, true);
                }
                self.shared.streams.lock().unwrap().remove(&key);
                self.answer(id, true, "", false);
            }
            Err(error) if id == 0 => self.log("error", &format!("{method} failed: {error}")),
            Err(error) => self.refuse(id, &error.code, &error.message),
        }
    }

    /// Answers a request the core made. More answers may follow when `more` is true. A notice (id 0) gets none, and
    /// neither does a core that a reload replaced.
    fn answer(&self, id: i64, ok: bool, value: &str, more: bool) {
        if id != 0 {
            let more = if more { r#","more":true"# } else { "" };
            let message = format!(r#"{{"id":{id},"ok":{ok},"value":{}{more}}}"#, encode(value));
            let mut told = self.told();
            if told.generation == self.generation {
                told.add(message);
                self.shared.ready.notify_one();
            }
        }
    }

    fn is_running(&self) -> bool {
        self.told().generation == self.generation
    }

    fn refuse(&self, id: i64, code: &str, message: &str) {
        self.answer(id, false, &format!(r#"{{"code":{},"message":{}}}"#, encode(code), encode(message)), false);
    }

    fn log(&self, level: &str, text: &str) {
        let name = &self.shared.name;
        match level {
            "debug" => glib::g_debug!("tscore", "[{name}] {text}"),
            "warn" => glib::g_warning!("tscore", "[{name}] {text}"),
            "error" | "fault" => glib::g_critical!("tscore", "[{name}] {text}"),
            _ => glib::g_info!("tscore", "[{name}] {text}"),
        }
    }

    fn told(&self) -> MutexGuard<'_, Told> {
        self.shared.told.lock().unwrap()
    }

    fn set_online(&self, online: bool) {
        let mut told = self.told();
        told.online = Some(online);
        told.add(format!(r#"{{"id":-1,"online":{online}}}"#));
        self.shared.ready.notify_one();
    }

    /// Tells the core when the network goes and comes back, and fails calls waiting on a stuck turn.
    fn watch(&self) {
        let monitor = gio::NetworkMonitor::default();
        let engine = self.clone();
        self.set_online(monitor.is_network_available());
        monitor.connect_network_changed(move |_, available| engine.set_online(available));
        let engine = self.clone();
        std::thread::Builder::new()
            .name(format!("{} watchdog", self.shared.name))
            .spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                    engine.fail_stuck_calls();
                }
            })
            .expect("the watchdog's thread couldn't start");
    }

    fn fail_stuck_calls(&self) {
        let started = self.shared.turn.load(Relaxed);
        if started == 0 || self.shared.now() - started < STUCK_AFTER.as_millis() as u64 {
            return;
        }
        let waiting: Vec<Waiting> = self.shared.calls.lock().unwrap().drain().map(|(_, call)| call).collect();
        if waiting.is_empty() {
            return;
        }
        self.log("error", &format!("a turn has run past {STUCK_AFTER:?}, so {} waiting calls failed as timeout", waiting.len()));
        for Waiting { function, reply, .. } in waiting {
            let _ = reply.try_send(Err(CoreError::new("timeout", format!("{function} waited on a turn that ran past {STUCK_AFTER:?}"))));
        }
    }

    fn start_thread(&self, core: Core) -> JoinHandle<()> {
        let running = self.clone();
        std::thread::Builder::new()
            .name(format!("{} core", self.shared.name))
            .stack_size(8 * 1024 * 1024)
            .spawn(move || running.run(core))
            .expect("the core's thread couldn't start")
    }

    /// The core's thread: hands the core each message in the inbox, in order, and drains its jobs after each.
    fn run(self, mut core: Core) {
        if let Core::Compiled(library) = &core {
            let context = Arc::as_ptr(&self.shared).cast_mut().cast::<c_void>();
            unsafe {
                (library.set_panic_sink)(Some(panicked), context);
                (library.set_callback)(c"send".as_ptr(), Some(std::mem::transmute::<SendFn, unsafe extern "C" fn()>(sent)), context);
                (library.init)();
                (library.drain)();
            }
        }
        while let Some(item) = self.next() {
            let (message, budget) = match item {
                Inbound::ToCore { message, budget, .. } => (message, budget),
                Inbound::FromCore(lines) => {
                    for line in lines {
                        self.handle(line.as_bytes());
                    }
                    continue;
                }
            };
            let started = Instant::now();
            self.shared.turn.store(self.shared.now(), Relaxed);
            match &mut core {
                Core::Compiled(library) => unsafe {
                    (library.receive)(message.as_ptr(), message.len());
                    (library.drain)();
                },
                Core::Dev(core) => core.receive(message.as_bytes()),
            }
            self.shared.turn.store(0, Relaxed);
            let took = started.elapsed();
            if took > budget {
                let head: String = message.chars().take(120).collect();
                self.log("warn", &format!("a turn took {took:?}, past its {budget:?} budget, handling {head}"));
            }
        }
    }

    /// Waits for what the core handles next, and gives nothing once another core takes its place. A stand-in has nothing
    /// to run, so what's for the core waits here for tscore dev's.
    fn next(&self) -> Option<Inbound> {
        let mut told = self.told();
        loop {
            if told.generation != self.generation {
                return None;
            }
            if !told.stand_in && !told.inbox.is_empty() {
                return told.inbox.pop_front();
            }
            told = self.shared.ready.wait(told).unwrap();
        }
    }

    /// A message from the core, on its thread inside receive or drain.
    fn handle(&self, bytes: &[u8]) {
        let message: Outgoing = match serde_json::from_slice(bytes) {
            Ok(message) => message,
            Err(error) => return self.log("fault", &format!("unreadable message from the core: {error}")),
        };
        match message.op.as_str() {
            "reply" => {
                if message.replay {
                    self.remember(message.id);
                }
                self.settle(message.id, Ok(message.value.unwrap_or_else(|| "null".into())));
            }
            "fail" => {
                let error = message.error.unwrap_or_else(|| CoreError { name: "Error".into(), ..CoreError::new("error", "the core failed") });
                if !error.stack.is_empty() && error.code != "cancelled" {
                    self.log("error", &error.stack);
                }
                if message.id == -1 {
                    self.log("error", &format!("a call made again after the reload failed: {error}"));
                }
                self.settle(message.id, Err(error));
            }
            "state" | "event" => {
                let (Some(name), Some(value)) = (message.name, message.value) else { return };
                let model = message.model.unwrap_or(0);
                let kind = if message.op == "state" { ValueKind::State } else { ValueKind::Event };
                if kind == ValueKind::State && model == 0 {
                    self.shared.keeper.write(&name, &value);
                    if self.shared.dev.is_some() {
                        self.told().states.insert(name.clone(), value.clone().into());
                    }
                }
                if let Some(listener) = self.shared.listeners.lock().unwrap().get(&model) {
                    let _ = listener.try_send(Value { kind, name, value, echo: message.echo.unwrap_or(0) });
                }
            }
            "native" => match NativeArguments::parse(message.args.as_deref().unwrap_or("[]")) {
                Ok(arguments) => {
                    let request = NativeRequest { id: message.id, generation: self.generation, interface: message.name.unwrap_or_default(), method: message.method.unwrap_or_default(), arguments };
                    let _ = self.shared.natives.try_send(request);
                }
                Err(error) => self.refuse(message.id, &error.code, &error.message),
            },
            "native.stop" => {
                if let Some(values) = self.shared.streams.lock().unwrap().remove(&(self.generation, message.target.unwrap_or(0))) {
                    end(values);
                }
            }
            "standin" => {
                self.told().stand_in = true;
                self.log("info", "this build's core runs in tscore dev: waiting for it");
            }
            _ => self.handle_io(message),
        }
    }

    fn settle(&self, id: i64, result: Result<String, CoreError>) {
        if let Some(call) = self.shared.calls.lock().unwrap().remove(&id) {
            let _ = call.reply.try_send(result);
        }
    }

    /// A call whose function is marked replay succeeded: a reloaded core gets it again.
    fn remember(&self, id: i64) {
        if self.shared.dev.is_none() {
            return;
        }
        let mut told = self.told();
        if let Some(Waiting { function, arguments, .. }) = self.shared.calls.lock().unwrap().get(&id) {
            told.replays.retain(|(made, _)| made != function);
            told.replays.push((function.clone(), arguments.clone()));
        }
    }

    /// Debug builds: `tscore state` and `tscore call` reach the core on a loopback port its name gives, as on the Mac.
    #[cfg(debug_assertions)]
    fn serve_control(&self) {
        let hash = self.shared.name.bytes().fold(2166136261u32, |hash, byte| (hash ^ byte as u32).wrapping_mul(16777619));
        let listener = match std::net::TcpListener::bind(("127.0.0.1", (47000 + hash % 2000) as u16)) {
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

    /// Reads one JSON line, calls the core with it, and answers with one JSON line.
    #[cfg(debug_assertions)]
    fn answer_control(&self, connection: std::net::TcpStream) {
        use std::io::{BufRead, Write};
        #[derive(Deserialize)]
        struct Request {
            call: String,
            args: Option<String>,
            model: Option<i64>,
        }
        let mut line = String::new();
        if std::io::BufReader::new(&connection).read_line(&mut line).is_err() {
            return;
        }
        let reply = match serde_json::from_str::<Request>(&line) {
            Ok(request) => match self.post_call(&request.call, request.args.as_deref().unwrap_or("[]"), request.model.unwrap_or(0)).recv_blocking() {
                Ok(Ok(value)) => serde_json::json!({ "ok": true, "value": value }),
                Ok(Err(error)) => serde_json::json!({ "ok": false, "code": error.code, "message": error.message }),
                Err(_) => serde_json::json!({ "ok": false, "code": "invalid", "message": "the core stopped" }),
            },
            Err(_) => serde_json::json!({ "ok": false, "code": "invalid", "message": "send one JSON line, like {\"call\":\"tscore.state\"}" }),
        };
        let _ = writeln!(&connection, "{reply}");
    }
}

impl Opened {
    fn message(&self, id: i64) -> String {
        format!(r#"{{"id":-1,"open":{},"model":{id},"args":{}}}"#, encode(&self.model), encode(&self.arguments))
    }
}

fn input_message(name: &str, model: i64, value: &str, seq: i64) -> String {
    format!(r#"{{"id":-1,"input":{},"model":{model},"value":{},"seq":{seq}}}"#, encode(name), encode(value))
}

/// Closed and emptied, a stream's loop in reply ends at once and its sender sees the core is done.
fn end(values: async_channel::Receiver<String>) {
    values.close();
    while values.try_recv().is_ok() {}
}

/// The compiled core's send callback. It's the first core, and its thread holds an engine for as long as it
/// runs, so the context outlives every call, and this borrows it without touching its count.
unsafe extern "C" fn sent(context: *mut c_void, bytes: *const u8, length: usize) {
    let engine = ManuallyDrop::new(Engine { shared: unsafe { Arc::from_raw(context.cast::<Shared>()) }, generation: 0 });
    engine.handle(unsafe { std::slice::from_raw_parts(bytes, length) });
}

unsafe extern "C" fn panicked(context: *mut c_void, message: *const u8, length: usize, _address: u64) {
    let shared = unsafe { &*context.cast::<Shared>() };
    let text = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(message, length) });
    glib::g_critical!("tscore", "[{}] {text}", shared.name);
}

/// Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Outgoing {
    op: String,
    id: i64,
    value: Option<String>,
    name: Option<String>,
    model: Option<i64>,
    echo: Option<i64>,
    args: Option<String>,
    error: Option<CoreError>,
    ms: Option<f64>,
    target: Option<i64>,
    url: Option<String>,
    method: Option<String>,
    headers: Vec<(String, String)>,
    body: Option<String>,
    protocols: Vec<String>,
    socket: Option<i64>,
    data: Option<String>,
    code: Option<u16>,
    reason: Option<String>,
    path: Option<String>,
    db: Option<i64>,
    sql: Option<String>,
    params: Vec<serde_json::Value>,
    level: Option<String>,
    message: Option<String>,
    replay: bool,
}
