use std::collections::HashSet;
use std::thread::JoinHandle;

use crate::engine::{Engine, Inbound, TURN_BUDGET, end, input_message};
use crate::{CoreError, encode};

impl Engine {
    /// Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the
    /// next core.
    pub(super) fn suspend(&mut self, thread: Option<JoinHandle<()>>) {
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
        streams.into_iter().filter_map(|(_, values)| values).for_each(end);
        self.stop_io();
    }

    /// Gives the next core what the last one had ahead of what's waiting: its state values, the device's news, the calls
    /// to make again and the open screen models.
    pub(super) fn resume(&self) {
        let mut told = self.told();
        let mut first = vec![format!(r#"{{"id":0,"restore":{}}}"#, encode(&told.states))];
        first.extend(told.system.clone());
        if let Some(online) = told.online {
            first.push(format!(r#"{{"id":-1,"online":{online}}}"#));
        }
        if let Some(active) = told.active {
            first.push(format!(r#"{{"id":-1,"active":{active}}}"#));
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
