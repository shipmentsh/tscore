//! The core's thread and what the app and the core tell each other.

mod calls;
mod core_error;
mod dispatch;
mod keeper;
mod library;
mod models;
mod natives;
mod system;
mod told;
mod turns;
mod wire;

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::dev::{Core, Dev};
use crate::io::{Grants, Handlers, Io};
use crate::{NativeRequest, encode};

pub(crate) use calls::Waiting;
pub use core_error::CoreError;
pub(crate) use keeper::Keeper;
pub use library::{CoreLibrary, PanicSink};
pub(crate) use models::{Opened, input_message};
pub use models::{Value, ValueKind};
pub(crate) use natives::end;
pub(crate) use told::{Inbound, Told};
pub(crate) use wire::Outgoing;

pub(crate) struct Shared {
    pub(crate) name: String,
    /// Where the core's files live: `app:/` paths, key-value files and kept values.
    pub(crate) folder: PathBuf,
    pub(crate) grants: Grants,
    pub(crate) handlers: Handlers,
    told: Mutex<Told>,
    pub(crate) ready: Condvar,
    /// A debug build under tscore dev remembers what a reloaded core is told.
    pub(crate) dev: Option<Dev>,
    pub(crate) calls: Mutex<HashMap<i64, Waiting>>,
    last_call: AtomicI64,
    last_model: AtomicI64,
    last_seq: AtomicI64,
    listeners: Mutex<HashMap<i64, async_channel::Sender<Value>>>,
    natives: async_channel::Sender<NativeRequest>,
    /// Native calls the core is waiting on, by generation and id, with their stream once the app gives one. A call the
    /// core stops is removed, so a stream that comes later is closed at once.
    pub(crate) streams: Mutex<HashMap<(u32, i64), Option<async_channel::Receiver<String>>>>,
    budgets: HashMap<String, Duration>,
    born: Instant,
    /// When the running turn started, in ms since `born` plus one; 0 between turns.
    turn: AtomicU64,
    keeper: Keeper,
    pub(crate) io: Io,
}

impl Shared {
    fn now(&self) -> u64 {
        self.born.elapsed().as_millis() as u64 + 1
    }
}

/// A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be.
pub(crate) const TURN_BUDGET: Duration = Duration::from_millis(100);

/// Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck.
const STUCK_AFTER: Duration = Duration::from_secs(10);

/// One running core. Clones share it.
#[derive(Clone)]
pub struct Engine {
    pub(crate) shared: Arc<Shared>,
    /// Which core this one's I/O and native answers are for.
    pub(crate) generation: u32,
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

impl Engine {
    /// Starts the core on a thread of its own, and returns what the generated code reads from it. Call it on the main thread.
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
        engine.tell_system();
        if engine.shared.dev.is_some() {
            engine.clone().follow_dev(library);
        } else {
            engine.start_thread(Core::Compiled(library));
        }
        engine.watch_network();
        engine.watch_time_zone();
        engine.watch_stuck_turns();
        #[cfg(debug_assertions)]
        engine.serve_control();
        Started { engine, values: received, natives: requests }
    }

    /// Answers a request the core made. More answers may follow when `more` is true. A notice (id 0) gets none, and
    /// neither does a core that a reload replaced.
    pub(crate) fn answer(&self, id: i64, ok: bool, value: &str, more: bool) {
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

    pub(crate) fn refuse(&self, id: i64, code: &str, message: &str) {
        self.answer(id, false, &format!(r#"{{"code":{},"message":{}}}"#, encode(code), encode(message)), false);
    }

    pub(crate) fn is_running(&self) -> bool {
        self.told().generation == self.generation
    }

    pub(crate) fn log(&self, level: &str, text: &str) {
        let name = &self.shared.name;
        match level {
            "debug" => glib::g_debug!("tscore", "[{name}] {text}"),
            "warn" => glib::g_warning!("tscore", "[{name}] {text}"),
            "error" | "fault" => glib::g_critical!("tscore", "[{name}] {text}"),
            _ => glib::g_info!("tscore", "[{name}] {text}"),
        }
    }

    pub(crate) fn told(&self) -> MutexGuard<'_, Told> {
        self.shared.told.lock().unwrap()
    }
}
