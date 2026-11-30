use std::time::Duration;

use crate::engine::Engine;

impl Engine {
    /// A timer on the main loop. One of 0 ms is `scheduler.yield()`, answered after what's already in the inbox.
    pub(super) fn start_timer(&self, id: i64, ms: f64) {
        if ms <= 0.0 {
            return self.answer(id, true, "", false);
        }
        let engine = self.clone();
        let key = (self.generation, id);
        // Held while the source is added, so a timer that fires at once still finds itself.
        let mut timers = self.shared.io.timers.lock().unwrap();
        let source = glib::timeout_add_once(Duration::from_micros((ms * 1000.0) as u64), move || {
            if engine.shared.io.timers.lock().unwrap().remove(&key).is_some() {
                engine.answer(id, true, "", false);
            }
        });
        timers.insert(key, source);
    }

    pub(super) fn cancel_timer(&self, id: i64) {
        if let Some(source) = self.shared.io.timers.lock().unwrap().remove(&(self.generation, id)) {
            source.remove();
        }
    }

    pub(super) fn stop_timers(&self) {
        for (_, source) in self.shared.io.timers.lock().unwrap().drain() {
            source.remove();
        }
    }
}
