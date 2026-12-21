//! The snapshot seam: the host feeds a [`ScreenSnapshot`] every flushed byte
//! and, on reattach, asks for bytes that redraw the session on a fresh terminal
//! of the same size. [[D-5C19-integrated-terminal]] records why [`AlacrittyScreen`]
//! was chosen over `vt100`, `libghostty-vt` and raw-byte replay.

pub mod alacritty;
mod tracked;

use std::sync::Arc;

pub use alacritty::AlacrittyScreen;

/// A model of the session's screen, owned by the session under its lock.
pub trait ScreenSnapshot: Send {
    /// Bytes the shell wrote, in order.
    fn feed(&mut self, bytes: &[u8]);
    fn resize(&mut self, cols: u16, rows: u16);
    /// Bytes that redraw the current screen, scrollback included. Takes
    /// `&mut self` because a model may have to switch screens to read one.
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
