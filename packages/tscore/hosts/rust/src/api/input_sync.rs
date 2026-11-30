use std::cell::Cell;

/// An input's place in the echo rule: the core's echoes are already on screen, and its own changes wait until every edit is acknowledged.
#[derive(Default)]
pub struct InputSync {
    sent: Cell<i64>,
    acknowledged: Cell<i64>,
}

impl InputSync {
    /// Records the seq of an edit just sent.
    pub fn send(&self, seq: i64) {
        self.sent.set(seq);
    }

    /// Whether a value from the core should replace the local one.
    pub fn accepts(&self, echo: i64) -> bool {
        if echo > 0 {
            self.acknowledged.set(self.acknowledged.get().max(echo));
            return false;
        }
        self.acknowledged.get() >= self.sent.get()
    }
}
