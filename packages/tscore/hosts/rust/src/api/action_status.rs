use std::cell::{Cell, RefCell};
use std::future::Future;
use std::sync::OnceLock;

use glib::prelude::*;
use glib::subclass::prelude::*;

use crate::CoreError;

mod imp {
    use super::*;

    #[derive(Default)]
    pub struct ActionStatus {
        pub running: Cell<u32>,
        pub failure: RefCell<Option<CoreError>>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for ActionStatus {
        const NAME: &'static str = "TscoreActionStatus";
        type Type = super::ActionStatus;
    }

    impl ObjectImpl for ActionStatus {
        fn properties() -> &'static [glib::ParamSpec] {
            static PROPERTIES: OnceLock<Vec<glib::ParamSpec>> = OnceLock::new();
            PROPERTIES.get_or_init(|| {
                vec![
                    glib::ParamSpecBoolean::builder("pending").read_only().build(),
                    glib::ParamSpecString::builder("failure-message").read_only().build(),
                ]
            })
        }

        fn property(&self, _id: usize, spec: &glib::ParamSpec) -> glib::Value {
            match spec.name() {
                "pending" => (self.running.get() > 0).to_value(),
                _ => self.failure.borrow().as_ref().map(|failure| failure.message.as_str()).to_value(),
            }
        }
    }
}

glib::wrapper! {
    /// Whether an action is running and how its last call failed. Its pending and failure-message properties notify.
    pub struct ActionStatus(ObjectSubclass<imp::ActionStatus>);
}

impl Default for ActionStatus {
    fn default() -> Self {
        glib::Object::new()
    }
}

/// Counts a call as running until it's dropped, whether it finished or was given up.
struct Running<'a>(&'a ActionStatus);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let running = &self.0.imp().running;
        running.set(running.get() - 1);
        if running.get() == 0 {
            self.0.notify("pending");
        }
    }
}

impl ActionStatus {
    /// Whether a call is running.
    pub fn pending(&self) -> bool {
        self.imp().running.get() > 0
    }

    /// The last call's failure, cleared when a call succeeds. A call a newer one replaced isn't a failure.
    pub fn failure(&self) -> Option<CoreError> {
        self.imp().failure.borrow().clone()
    }

    /// Runs a call, keeping pending and failure up to date.
    pub async fn track<T>(&self, call: impl Future<Output = Result<T, CoreError>>) -> Result<T, CoreError> {
        let imp = self.imp();
        imp.running.set(imp.running.get() + 1);
        if imp.running.get() == 1 {
            self.notify("pending");
        }
        let running = Running(self);
        let result = call.await;
        drop(running);
        let failure = match &result {
            Err(error) if error.code == "cancelled" => return result,
            Ok(_) if imp.failure.borrow().is_none() => return result,
            Ok(_) => None,
            Err(error) => Some(error.clone()),
        };
        *imp.failure.borrow_mut() = failure;
        self.notify("failure-message");
        result
    }
}
