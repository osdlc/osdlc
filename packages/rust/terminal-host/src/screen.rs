//! The snapshot seam: the host feeds a [`ScreenSnapshot`] every flushed byte
//! and, on reattach, asks for bytes that redraw the session on a fresh terminal
//! of the same size. [`AlacrittyScreen`] is the default model, a
//! headless `alacritty_terminal` grid.
//!
//! Experimental: the trait and the factory may change in a minor release.

mod alacritty;
mod tracked;

use std::sync::Arc;

pub use alacritty::AlacrittyScreen;

/// A model of the session's screen, owned by the session under its lock.
pub trait ScreenSnapshot: Send {
    /// Bytes the shell wrote, in order.
    fn feed(&mut self, bytes: &[u8]);
    /// The terminal's new size.
    fn resize(&mut self, cols: u16, rows: u16);
    /// Bytes that redraw the current screen, scrollback included. The stream
    /// goes on after them, so they end with any sequence or character that the
    /// bytes fed so far left unfinished. Takes `&mut self` because a model may
    /// have to switch screens to read one.
    fn snapshot(&mut self) -> Vec<u8>;
    /// What a terminal would write back for the queries in the bytes fed since
    /// the last call (device attributes, cursor position, mode reports). The
    /// session sends them when no view saw the query, so a shell waiting for an
    /// answer (fish waits 10 s for device attributes) is not held up.
    fn take_replies(&mut self) -> Vec<u8> {
        Vec::new()
    }
}

/// Makes the screen model for a new session of `(cols, rows)`.
pub type ScreenFactory = Arc<dyn Fn(u16, u16) -> Box<dyn ScreenSnapshot> + Send + Sync>;
