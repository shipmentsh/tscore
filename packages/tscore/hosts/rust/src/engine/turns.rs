use std::ffi::c_void;
use std::sync::Arc;
use std::sync::atomic::Ordering::Relaxed;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::library::{SendFn, panicked, sent};
use super::{Core, Engine, Inbound, STUCK_AFTER, Waiting};
use crate::CoreError;

impl Engine {
    pub(crate) fn start_thread(&self, core: Core) -> JoinHandle<()> {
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
            match item {
                Inbound::ToCore { message, budget, .. } => self.turn(&mut core, &message, budget),
                Inbound::FromCore(lines) => lines.iter().for_each(|line| self.handle(line.as_bytes())),
            }
        }
    }

    /// Hands the core one message, and logs a turn that ran past its budget.
    fn turn(&self, core: &mut Core, message: &str, budget: Duration) {
        let started = Instant::now();
        self.shared.turn.store(self.shared.now(), Relaxed);
        match core {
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

    /// Fails calls waiting on a stuck turn, checked each second.
    pub(crate) fn watch_stuck_turns(&self) {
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
}
