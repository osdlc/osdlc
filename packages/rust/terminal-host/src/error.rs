//! The host's error type.

use crate::SessionId;

/// What a host operation can fail with.
#[derive(Debug, thiserror::Error)]
pub enum HostError {
    #[error("no session {0}")]
    NoSession(SessionId),
    #[error("no attachment {0} on session {1}")]
    NoAttachment(u64, SessionId),
    #[error("no profile {0:?}")]
    NoProfile(String),
    #[error("spawn needs a profile or a command")]
    NothingToSpawn,
    #[error("spawn refused by policy: {0}")]
    Refused(String),
    #[error("pty: {0}")]
    Pty(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}
