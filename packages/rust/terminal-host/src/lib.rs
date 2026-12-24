//! PTY session host for an application's integrated terminal.
//!
//! [`SessionHost`] is the one set of operations both transports expose: Tauri
//! IPC (feature `tauri`, module `ipc`) and HTTP plus WebSocket (feature `http`,
//! module `http`). [`InProcessHost`] runs the PTYs inside the application's process.
//! The protocol is in the crate README, the wire format in [`frame`].
//!
//! Unix only (Linux and macOS): the host signals each child's process group. On other targets
//! the crate compiles to nothing, so a workspace build on Windows still passes.
#![cfg(unix)]

/// The README's code, compiled as a doc-test.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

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
pub(crate) const COALESCE_DELAY: std::time::Duration = std::time::Duration::from_millis(5);
/// Output is flushed when this many bytes are pending.
pub(crate) const COALESCE_MAX_BYTES: usize = 64 * 1024;
/// Reading pauses when the primary attachment has more than this many unacked
/// bytes, about 32 full frames. A window of 100,000 bytes holds about 1.5 of our frames, and
/// throughput fell to one ack round trip per frame.
#[doc(hidden)]
pub const PAUSE_ABOVE_UNACKED: u64 = 2 * 1024 * 1024;
/// Reading resumes when the primary attachment is below this many unacked bytes.
#[doc(hidden)]
pub const RESUME_BELOW_UNACKED: u64 = 512 * 1024;

/// A session's id, unique within a host.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SessionId(String);

impl SessionId {
    /// The id as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<String> for SessionId {
    fn from(id: String) -> Self {
        Self(id)
    }
}

impl From<&str> for SessionId {
    fn from(id: &str) -> Self {
        Self(id.to_owned())
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// One window's view of a session. Unique within a host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AttachmentId(u64);

impl AttachmentId {
    /// An id from its number, as a client sends it back.
    #[must_use]
    pub fn new(id: u64) -> Self {
        Self(id)
    }

    /// The id's number.
    #[must_use]
    pub fn get(self) -> u64 {
        self.0
    }
}

impl fmt::Display for AttachmentId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// How to start a session. Name a `profile`, or give a `command`.
///
/// Start from [`Default`] and set what differs with the `with_*` methods.
///
/// ```
/// use terminal_host::SpawnRequest;
///
/// let req = SpawnRequest::default()
///     .with_command("/bin/sh")
///     .with_args(["-c", "echo hi"])
///     .with_size(100, 30);
/// assert_eq!((req.cols, req.rows), (100, 30));
/// ```
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[non_exhaustive]
pub struct SpawnRequest {
    /// The id of a [`Profile`] to run.
    pub profile: Option<String>,
    /// A program to run when no profile is named.
    pub command: Option<String>,
    /// Arguments for `command`; for a profile, only when it takes them.
    pub args: Vec<String>,
    /// The starting directory; the host's default when `None` or not a directory.
    pub cwd: Option<std::path::PathBuf>,
    /// Variables for the child, over the profile's and the host's.
    pub env: std::collections::BTreeMap<String, String>,
    /// The starting width; a `cols` or `rows` of 0 (the default) means 80×24.
    pub cols: u16,
    /// The starting height; see `cols`.
    pub rows: u16,
    /// A title to show until the program sets one.
    pub title: Option<String>,
}

/// How a child ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct ExitInfo {
    /// The exit code, when the child exited.
    pub code: Option<i32>,
    /// The signal's name, when a signal ended the child.
    pub signal: Option<String>,
}

impl ExitInfo {
    /// How a child ended: by exit `code`, or by the named `signal`.
    #[must_use]
    pub fn new(code: Option<i32>, signal: Option<String>) -> Self {
        Self { code, signal }
    }
}

/// A session as `spawn` and `list` report it.
///
/// ```
/// use terminal_host::{HostConfig, InProcessHost, SessionHost, SpawnRequest};
///
/// let host = InProcessHost::new(HostConfig::default());
/// let info = host
///     .spawn(SpawnRequest::default().with_command("/bin/cat"))
///     .unwrap();
/// assert_eq!(host.list()[0].id, info.id);
/// assert!(info.exit.is_none());
/// host.kill(&info.id, None).unwrap();
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct SessionInfo {
    /// The session's id.
    pub id: SessionId,
    /// The child's process id, which is also its process group id.
    pub pid: u32,
    /// The directory the shell last reported (OSC 7 or OSC 633;P;Cwd=), else
    /// where it started.
    pub cwd: String,
    /// The title the program last set, else the one the request gave, else the profile's name or
    /// the command.
    pub title: String,
    /// Columns.
    pub cols: u16,
    /// Rows.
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
    /// How many views are attached.
    pub attachments: usize,
}

impl SpawnRequest {
    /// Names the profile to run; see [`Profile`].
    #[must_use]
    pub fn with_profile(mut self, id: impl Into<String>) -> Self {
        self.profile = Some(id.into());
        self
    }

    /// Names a program to run, when no profile is named.
    #[must_use]
    pub fn with_command(mut self, command: impl Into<String>) -> Self {
        self.command = Some(command.into());
        self
    }

    /// Sets the arguments.
    #[must_use]
    pub fn with_args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.args = args.into_iter().map(Into::into).collect();
        self
    }

    /// Sets the starting directory.
    #[must_use]
    pub fn with_cwd(mut self, cwd: impl Into<std::path::PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    /// Sets one environment variable for the child.
    #[must_use]
    pub fn with_env(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.env.insert(key.into(), value.into());
        self
    }

    /// Sets several environment variables for the child.
    #[must_use]
    pub fn with_envs<I, K, V>(mut self, vars: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.env
            .extend(vars.into_iter().map(|(k, v)| (k.into(), v.into())));
        self
    }

    /// Sets the starting size.
    #[must_use]
    pub fn with_size(mut self, cols: u16, rows: u16) -> Self {
        self.cols = cols;
        self.rows = rows;
        self
    }

    /// Sets the title shown until the program sets one.
    #[must_use]
    pub fn with_title(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }
}

/// What `attach` returns.
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct AttachInfo {
    /// The new attachment's id.
    pub attachment: AttachmentId,
    /// Bytes that redraw the session; see [`screen`]. They can end inside an escape sequence or a
    /// character that the first `Output` frame goes on with, so write nothing in between.
    pub snapshot: Vec<u8>,
    /// The stream offset the snapshot covers up to, where the first `Output`
    /// frame starts.
    pub seq: u64,
    /// Columns.
    pub cols: u16,
    /// Rows.
    pub rows: u16,
    /// Set when the session ended before this attach: the snapshot holds all
    /// its output and no `Exit` frame follows. When `None`, exactly one `Exit`
    /// frame arrives after the last output.
    pub exit: Option<ExitInfo>,
}

/// What a sink says about a frame it was handed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Delivery {
    /// The frame was taken.
    Sent,
    /// The sink dropped the frame. After an `Output` frame, the host resyncs it
    /// on the next flush with a reset plus a fresh snapshot. After a `Resized`
    /// frame, it sends the size again then. No other frame is repeated.
    Lagging,
    /// The sink is gone; the host drops the attachment.
    Closed,
}

/// Where an attachment's frames go. `send` runs under the session lock, so it
/// must not block or call the host: hand the frame to a channel or a socket
/// queue and return.
pub trait FrameSink: Send + Sync {
    /// Takes one frame, or says why not.
    fn send(&self, frame: &Frame) -> Delivery;
}

/// The operations of the protocol, independent of transport.
///
/// [`InProcessHost`] is the implementation in this crate; the `tauri` and `http` adapters wrap
/// any `Arc<dyn SessionHost>`.
///
/// ```
/// use std::sync::Arc;
/// use terminal_host::{HostConfig, InProcessHost, SessionHost};
///
/// let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
/// assert!(host.list().is_empty());
/// assert!(!host.profiles().is_empty());
/// ```
///
/// # Errors
///
/// An unknown session or attachment; for `spawn`, `write` and `resize` also a
/// missing profile or command, a policy refusal, or a PTY or I/O failure.
pub trait SessionHost: Send + Sync {
    /// The shells and commands a spawn may name.
    fn profiles(&self) -> Vec<Profile>;
    /// Starts a session.
    fn spawn(&self, req: SpawnRequest) -> Result<SessionInfo, HostError>;
    /// Atomically snapshots the screen, records `seq` and registers `sink`.
    fn attach(&self, id: &SessionId, sink: Arc<dyn FrameSink>) -> Result<AttachInfo, HostError>;
    /// Bytes for the shell's stdin. `from` marks the attachment as the latest
    /// input, which makes it the size owner and the flow-control primary.
    /// Blocks while the program leaves a full PTY buffer unread, which can last
    /// until its output is acked: do not call it where the acks come from.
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
    /// Removes an attachment; its sink gets no more frames.
    fn detach(&self, id: &SessionId, attachment: AttachmentId) -> Result<(), HostError>;
    /// `None`: SIGHUP the process group, then SIGKILL after
    /// [`HostConfig::sigkill_timeout`]. `Some`: that one signal. Killing an
    /// exited session removes it.
    fn kill(&self, id: &SessionId, signal: Option<i32>) -> Result<(), HostError>;
    /// Every session the host still holds.
    fn list(&self) -> Vec<SessionInfo>;
    /// The session's counters.
    fn stats(&self, id: &SessionId) -> Result<Stats, HostError>;
}
