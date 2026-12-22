//! The host's error type.

use crate::SessionId;

/// What a host operation can fail with.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum HostError {
    /// No session has this id, or it was already forgotten.
    #[error("no session {0}")]
    NoSession(SessionId),
    /// The session has no attachment with this id. Carries the attachment id, then the session.
    #[error("no attachment {0} on session {1}")]
    NoAttachment(u64, SessionId),
    /// No profile has this id.
    #[error("no profile {0:?}")]
    NoProfile(String),
    /// The request named neither a profile nor a command.
    #[error("spawn needs a profile or a command")]
    NothingToSpawn,
    /// A [`SpawnPolicy`](crate::SpawnPolicy) refused the spawn; carries its reason.
    #[error("spawn refused by policy: {0}")]
    Refused(String),
    /// The PTY could not be opened or the child could not be started.
    #[error("pty: {0}")]
    Pty(String),
    /// An I/O error on the PTY.
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}
