//! The one error agent-install returns.

use std::fmt;
use std::io;

/// What went wrong, as a word a caller can branch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum ErrorKind {
    /// The options cannot work: an unknown harness, a malformed version or
    /// checksum, a home or work folder that is an empty path or not UTF-8.
    Usage,
    /// The harness does not install on this operating system or CPU, or the
    /// home folder cannot be found.
    Unsupported,
    /// A cursor build has no built-in checksum and none was passed.
    NoChecksum,
    /// A download did not match its checksum.
    ChecksumMismatch,
    /// A program failed: curl, an installer, npm, tar, or the installed CLI's
    /// `--version`. Also an install that its host stopped.
    StepFailed,
    /// A folder, file or link could not be made, removed, read or written. The
    /// TypeScript package lets Node's own error through here; both commands
    /// report it as `error`.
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

    /// What went wrong. [`ErrorKind::Usage`] means fix the options, and
    /// [`ErrorKind::NoChecksum`] means pass `sha256`; the others mean look at
    /// the machine or the download.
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
