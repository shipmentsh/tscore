use std::ffi::{c_char, c_void};
use std::mem::ManuallyDrop;
use std::sync::Arc;

use super::{Engine, Shared};

pub(crate) type SendFn = unsafe extern "C" fn(*mut c_void, *const u8, usize);

/// Where a core reports a panic: its context, the message, and the address it happened at.
pub type PanicSink = unsafe extern "C" fn(*mut c_void, *const u8, usize, u64);

/// A compiled core's C functions. The generated Rust fills it in; apps don't.
pub struct CoreLibrary {
    /// Runs the core's top level.
    pub init: unsafe extern "C" fn(),
    /// Runs the core's pending jobs.
    pub drain: unsafe extern "C" fn(),
    /// Hands the core one message.
    pub receive: unsafe extern "C" fn(*const u8, usize),
    /// Registers the callback the core sends its messages through.
    pub set_callback: unsafe extern "C" fn(*const c_char, Option<unsafe extern "C" fn()>, *mut c_void) -> i32,
    /// Registers where the core reports a panic.
    pub set_panic_sink: unsafe extern "C" fn(Option<PanicSink>, *mut c_void),
}

/// The compiled core's send callback. It's the first core, and its thread holds an engine for as long as it
/// runs, so the context outlives every call, and this borrows it without touching its count.
pub(crate) unsafe extern "C" fn sent(context: *mut c_void, bytes: *const u8, length: usize) {
    let engine = ManuallyDrop::new(Engine { shared: unsafe { Arc::from_raw(context.cast::<Shared>()) }, generation: 0 });
    engine.handle(unsafe { borrowed(bytes, length) });
}

/// The bytes the core passed, or none for a null pointer, which from_raw_parts mustn't get even with length 0.
unsafe fn borrowed<'a>(bytes: *const u8, length: usize) -> &'a [u8] {
    if bytes.is_null() {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(bytes, length) }
    }
}

pub(crate) unsafe extern "C" fn panicked(context: *mut c_void, message: *const u8, length: usize, _address: u64) {
    let shared = unsafe { &*context.cast::<Shared>() };
    let text = String::from_utf8_lossy(unsafe { borrowed(message, length) });
    glib::g_critical!("tscore", "[{}] {text}", shared.name);
}
