use std::collections::{BTreeMap, VecDeque};
use std::time::Duration;

use super::{Opened, TURN_BUDGET};

/// What the core's thread handles next.
pub(crate) enum Inbound {
    /// A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.
    ToCore { message: String, budget: Duration, call: i64, kept: bool },
    /// A turn's lines from a core running in tscore dev.
    FromCore(Vec<String>),
}

/// What a core is told, behind one lock so it gets each once.
#[derive(Default)]
pub(crate) struct Told {
    pub(crate) inbox: VecDeque<Inbound>,
    /// Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped.
    pub(crate) generation: u32,
    /// The compiled core is a stand-in with nothing in it: the core runs in tscore dev.
    pub(crate) stand_in: bool,
    /// For a reloaded core: the state values the last one had.
    pub(crate) states: BTreeMap<String, serde_json::Value>,
    /// The last successful call of each function marked replay, in the order they were made, to make again.
    pub(crate) replays: Vec<(String, String)>,
    /// Open screen models with their inputs' last values, to open again.
    pub(crate) opened: BTreeMap<i64, Opened>,
    pub(crate) online: Option<bool>,
    pub(crate) active: Option<bool>,
    /// The platform, app version, locale and time zone, as the core was told them.
    pub(crate) system: Option<String>,
}

impl Told {
    pub(crate) fn add(&mut self, message: String) {
        self.inbox.push_back(Inbound::ToCore { message, budget: TURN_BUDGET, call: 0, kept: false });
    }

    /// Drops what the next core is told again.
    pub(crate) fn keep_waiting(&mut self) {
        self.inbox.retain(|item| matches!(item, Inbound::ToCore { kept: true, .. }));
    }
}
