//! What the generated code builds on: action status, inputs, events, native calls, and kept values.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use glib::prelude::*;
use glib::subclass::prelude::*;
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::{CoreError, encode};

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

/// Things that happen once each. Each receiver gets every event sent after it subscribed, until it's dropped.
pub struct CoreEvents<T> {
    listeners: RefCell<Vec<async_channel::Sender<T>>>,
}

impl<T> Default for CoreEvents<T> {
    fn default() -> Self {
        CoreEvents { listeners: RefCell::default() }
    }
}

impl<T: Clone> CoreEvents<T> {
    /// A receiver of the events from now on.
    pub fn subscribe(&self) -> async_channel::Receiver<T> {
        let (sender, receiver) = async_channel::unbounded();
        self.listeners.borrow_mut().push(sender);
        receiver
    }

    /// Hands an event to every receiver, and forgets the dropped ones.
    pub fn send(&self, value: T) {
        self.listeners.borrow_mut().retain(|listener| listener.try_send(value.clone()).is_ok());
    }
}

/// A native method's arguments, read in order as their types.
pub struct NativeArguments {
    values: std::vec::IntoIter<serde_json::Value>,
}

impl NativeArguments {
    pub(crate) fn parse(json: &str) -> Result<Self, CoreError> {
        let values: Vec<serde_json::Value> = serde_json::from_str(json).map_err(|_| CoreError::invalid("a native call's arguments aren't a list"))?;
        Ok(NativeArguments { values: values.into_iter() })
    }

    /// The next argument, as null when the core left it out.
    pub fn read<T: DeserializeOwned>(&mut self) -> Result<T, CoreError> {
        serde_json::from_value(self.values.next().unwrap_or_default()).map_err(|error| CoreError::invalid(format!("a native call's argument couldn't be read: {error}")))
    }
}

/// A call to a native interface's method, for the generated code to hand to the app's implementation on the main loop.
pub struct NativeRequest {
    /// The request's id; 0 for a notice nobody answers.
    pub id: i64,
    /// The core that made it.
    pub(crate) generation: u32,
    /// The interface's name in TypeScript.
    pub interface: String,
    /// The method's name in TypeScript.
    pub method: String,
    /// Its arguments.
    pub arguments: NativeArguments,
}

/// What a native method gives back.
pub enum NativeResult {
    /// A value as JSON.
    Value(String),
    /// Nothing: a notice, or a call without a result.
    None,
    /// Values as JSON, until the sender closes.
    Stream(async_channel::Receiver<String>),
}

impl NativeResult {
    /// A value, as JSON.
    pub fn value<T: Serialize>(value: &T) -> Self {
        NativeResult::Value(encode(value))
    }

    /// Passes on each value the app sends until it closes its sender, or the core stops the stream.
    pub fn stream<T: Serialize + 'static>(values: async_channel::Receiver<T>) -> Self {
        let (sender, receiver) = async_channel::unbounded();
        glib::spawn_future_local(async move {
            while let Ok(value) = values.recv().await {
                if sender.send(encode(&value)).await.is_err() {
                    break;
                }
            }
        });
        NativeResult::Stream(receiver)
    }
}

/// The values of states marked keep, as files, so the first window can draw them before the core is ready.
pub(crate) struct Keeper {
    folder: PathBuf,
    names: HashSet<String>,
    sizes: Mutex<HashMap<String, usize>>,
    /// What was kept when the app started, read before the core's first values replace it.
    first: HashMap<String, String>,
}

const PER_VALUE: usize = 256 * 1024;
const PER_APP: usize = 1024 * 1024;

impl Keeper {
    pub(crate) fn new(folder: PathBuf, names: &[&str]) -> Self {
        let first: HashMap<String, String> = names.iter().filter_map(|name| Some((name.to_string(), std::fs::read_to_string(folder.join(name)).ok()?))).collect();
        let sizes = names.iter().map(|name| (name.to_string(), first.get(*name).map_or(0, String::len))).collect();
        Keeper { folder, names: names.iter().map(|name| name.to_string()).collect(), sizes: Mutex::new(sizes), first }
    }

    pub(crate) fn read(&self, name: &str) -> Option<&str> {
        self.first.get(name).map(String::as_str)
    }

    /// A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped.
    pub(crate) fn write(&self, name: &str, value: &str) {
        if !self.names.contains(name) {
            return;
        }
        let file = self.folder.join(name);
        let mut sizes = self.sizes.lock().unwrap();
        let others: usize = sizes.iter().filter(|(other, _)| *other != name).map(|(_, size)| size).sum();
        if value.len() > PER_VALUE || others + value.len() > PER_APP {
            let _ = std::fs::remove_file(&file);
            sizes.insert(name.to_string(), 0);
            return;
        }
        let next = self.folder.join(format!("{name}.new"));
        if std::fs::create_dir_all(&self.folder).and_then(|()| std::fs::write(&next, value)).and_then(|()| std::fs::rename(&next, &file)).is_ok() {
            sizes.insert(name.to_string(), value.len());
        }
    }
}
