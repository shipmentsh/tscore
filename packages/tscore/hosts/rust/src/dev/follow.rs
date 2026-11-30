use std::time::Duration;

use super::Core;
use super::dev_core::DevCore;
use crate::CoreLibrary;
use crate::engine::{Engine, Inbound};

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
}
