//! PTY session host for an app's integrated terminal.
//!
//! [`SessionHost`] is the one set of operations both transports expose: Tauri
//! IPC (feature `tauri`, module `ipc`) and HTTP plus WebSocket (feature `http`,
//! module `http`). [`InProcessHost`] runs the PTYs inside the app's process.
//! The protocol is in the crate README, the wire format in [`frame`].
//!
//! Unix only (Linux and macOS): the host signals each child's process group. On other targets
//! the crate compiles to nothing, so a workspace build on Windows still passes.
#![cfg(unix)]

mod error;
pub mod frame;
mod host;
#[cfg(feature = "http")]
pub mod http;
#[cfg(feature = "tauri")]
pub mod ipc;
pub mod osc;
pub mod policy;
pub mod profile;
pub mod screen;
mod session;
pub mod stats;
pub mod wire;

use std::fmt;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

pub use error::HostError;
pub use frame::{Body, Frame, FrameError};
pub use host::{HostConfig, InProcessHost};
pub use policy::{
    AllowAll, CwdAllowlist, EnvPolicy, InheritEnv, ResolvedSpawn, SpawnPolicy, StripEnv,
};
pub use profile::{Profile, detect_profiles, detect_profiles_from};
pub use screen::{AlacrittyScreen, ScreenFactory, ScreenSnapshot};
pub use stats::Stats;

/// The coalescing window: output goes out at once when nothing was flushed in
/// the last [`COALESCE_DELAY`], else when the window ends or at
/// [`COALESCE_MAX_BYTES`].
pub const COALESCE_DELAY: std::time::Duration = std::time::Duration::from_millis(5);
/// Output is flushed when this many bytes are pending.
pub const COALESCE_MAX_BYTES: usize = 64 * 1024;
/// Reading pauses when the primary attachment has more than this many unacked
/// bytes, about 32 full frames. VS Code's 100,000 held ~1.5 of our frames, and
/// throughput fell to one ack round trip per frame.
pub const PAUSE_ABOVE_UNACKED: u64 = 2 * 1024 * 1024;
/// Reading resumes when the primary attachment is below this many unacked bytes.
pub const RESUME_BELOW_UNACKED: u64 = 512 * 1024;

/// A session's id, unique within a host.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SessionId(pub String);

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// One window's view of a session. Unique within a host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AttachmentId(pub u64);

/// How to start a session. Name a `profile`, or give a `command`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpawnRequest {
    pub profile: Option<String>,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: Option<std::path::PathBuf>,
    pub env: std::collections::BTreeMap<String, String>,
    /// The starting size; a `cols` or `rows` of 0 (the default) means 80×24.
    pub cols: u16,
    pub rows: u16,
    pub title: Option<String>,
}

/// How a child ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExitInfo {
    pub code: Option<i32>,
    pub signal: Option<String>,
}

/// A session as `spawn` and `list` report it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: SessionId,
    pub pid: u32,
    /// The directory the shell last reported (OSC 7 or OSC 633;P;Cwd=), else
    /// where it started.
    pub cwd: String,
    pub title: String,
    pub cols: u16,
    pub rows: u16,
    /// Set once the session ended and its final output was delivered; `None`
    /// while a dead child's output still drains.
    pub exit: Option<ExitInfo>,
    /// From OSC 633;E.
    pub last_command: Option<String>,
    /// Exit code of the last finished command (OSC 133;D or 633;D).
    pub last_exit: Option<i32>,
    /// Process group id of the PTY's foreground job.
    pub foreground_pid: Option<i32>,
    pub attachments: usize,
}

/// What `attach` returns.
#[derive(Debug, Clone)]
pub struct AttachInfo {
    pub attachment: AttachmentId,
    /// Bytes that redraw the session; see [`screen`].
    pub snapshot: Vec<u8>,
    /// The stream offset the snapshot covers up to, where the first `Output`
    /// frame starts.
    pub seq: u64,
    pub cols: u16,
    pub rows: u16,
    /// Set when the session ended before this attach: the snapshot holds all
    /// its output and no `Exit` frame follows. When `None`, exactly one `Exit`
    /// frame arrives after the last output.
    pub exit: Option<ExitInfo>,
}

/// What a sink says about a frame it was handed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Sent,
    /// The sink dropped the frame; the host resyncs it on the next flush with
    /// a reset plus a fresh snapshot.
    Lagging,
    /// The sink is gone; the host drops the attachment.
    Closed,
}

/// Where an attachment's frames go. `send` runs under the session lock, so it
/// must not block: hand the frame to a channel or a socket queue and return.
pub trait FrameSink: Send + Sync {
    fn send(&self, frame: &Frame) -> Delivery;
}

/// The operations of the protocol, independent of transport.
///
/// # Errors
///
/// An unknown session or attachment; for `spawn`, `write` and `resize` also a
/// missing profile or command, a policy refusal, or a PTY or I/O failure.
pub trait SessionHost: Send + Sync {
    fn profiles(&self) -> Vec<Profile>;
    fn spawn(&self, req: SpawnRequest) -> Result<SessionInfo, HostError>;
    /// Atomically snapshots the screen, records `seq` and registers `sink`.
    fn attach(&self, id: &SessionId, sink: Arc<dyn FrameSink>) -> Result<AttachInfo, HostError>;
    /// Bytes for the shell's stdin. `from` marks the attachment as the latest
    /// input, which makes it the size owner and the flow-control primary.
    fn write(
        &self,
        id: &SessionId,
        from: Option<AttachmentId>,
        data: &[u8],
    ) -> Result<(), HostError>;
    /// An attachment's size. Applied to the PTY only while it owns the size.
    fn resize(
        &self,
        id: &SessionId,
        attachment: AttachmentId,
        cols: u16,
        rows: u16,
    ) -> Result<(), HostError>;
    /// The attachment took focus: it owns the size and governs flow control.
    fn focus(&self, id: &SessionId, attachment: AttachmentId) -> Result<(), HostError>;
    /// The client processed `bytes` more bytes of output.
    fn ack(&self, id: &SessionId, attachment: AttachmentId, bytes: u64) -> Result<(), HostError>;
    fn detach(&self, id: &SessionId, attachment: AttachmentId) -> Result<(), HostError>;
    /// `None`: SIGHUP the process group, then SIGKILL after
    /// [`HostConfig::sigkill_timeout`]. `Some`: that one signal. Killing an
    /// exited session removes it.
    fn kill(&self, id: &SessionId, signal: Option<i32>) -> Result<(), HostError>;
    fn list(&self) -> Vec<SessionInfo>;
    fn stats(&self, id: &SessionId) -> Result<Stats, HostError>;
}
