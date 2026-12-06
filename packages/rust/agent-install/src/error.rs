//! The one error agent-install returns.

use std::fmt;
use std::io;

/// What went wrong, as a word a caller can branch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum ErrorKind {
    /// The options cannot work: an unknown harness, a malformed version or
    /// checksum.
    Usage,
    /// The harness does not install on this operating system or CPU.
    Unsupported,
    /// A cursor build has no built-in checksum and none was passed.
    NoChecksum,
    /// A download did not match its checksum.
    ChecksumMismatch,
    /// A step failed: a download, an installer, or the installed CLI's
    /// `--version`.
    StepFailed,
    /// A file step (a folder, a link, reading a download) failed with an I/O
    /// error. The TypeScript package lets Node's own error through here; its
    /// command reports both as `error`.
    Io,
}

impl ErrorKind {
    /// The kind as the TypeScript package and the command's `--json` error
    /// document spell it: `usage`, `unsupported`, `no-checksum`,
    /// `checksum-mismatch`, `step-failed`, or `error` for [`ErrorKind::Io`].
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Usage => "usage",
            Self::Unsupported => "unsupported",
            Self::NoChecksum => "no-checksum",
            Self::ChecksumMismatch => "checksum-mismatch",
            Self::StepFailed => "step-failed",
            Self::Io => "error",
        }
    }
}

impl fmt::Display for ErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The one error agent-install returns, for any failure of a plan or a run:
/// a [`kind`](Error::kind) to branch on and one sentence a person can act on.
#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct Error {
    kind: ErrorKind,
    message: String,
    #[source]
    source: Option<io::Error>,
}

impl Error {
    /// An error of `kind` with `message`.
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            source: None,
        }
    }

    /// An [`ErrorKind::Io`] error: `<what>: <error>`.
    pub(crate) fn io(what: impl fmt::Display, error: io::Error) -> Self {
        Self {
            kind: ErrorKind::Io,
            message: format!("{what}: {error}"),
            source: Some(error),
        }
    }

    /// What went wrong. [`ErrorKind::Usage`] means fix the options; the others
    /// mean look at the machine.
    pub fn kind(&self) -> ErrorKind {
        self.kind
    }

    /// The message, as [`Display`](fmt::Display) prints it.
    pub fn message(&self) -> &str {
        &self.message
    }
}

/// agent-install's `Result`.
pub type Result<T, E = Error> = std::result::Result<T, E>;
