use std::cell::RefCell;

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
