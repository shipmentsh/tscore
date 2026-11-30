//! What the generated code builds on: action status, inputs, events, native calls, and JSON.

mod action_status;
mod core_events;
mod input_sync;
mod json;
mod native;

pub use action_status::ActionStatus;
pub use core_events::CoreEvents;
pub use input_sync::InputSync;
pub use json::{decode, encode};
pub use native::{NativeArguments, NativeRequest, NativeResult};
