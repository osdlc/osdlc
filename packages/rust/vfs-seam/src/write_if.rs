//! The compare-and-swap write: [`Expect`], [`WriteOutcome`], the guarantee a
//! backend states, and the one etag definition every backend shares.

use std::path::Path;

use sha2::{Digest, Sha256};

use crate::error::VfsError;
use crate::vfs::Vfs;

/// The etag of some bytes: lowercase-hex sha256.
///
/// The one definition, so an etag means the same on a disk, in memory and in
/// any other backend, and a caller can carry one from a read on one host to a
/// write on another.
///
/// ```
/// assert_eq!(
///     vfs_seam::etag(b"abc"),
///     "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
/// );
/// ```
#[must_use]
pub fn etag(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// What the caller last saw at the path it is writing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Expect<'a> {
    /// Nothing: create only. Anything there is a conflict.
    Absent,
    /// The file with this etag (see [`etag`]). A different file, or none, is
    /// a conflict.
    Etag(&'a str),
    /// Whatever is there: a deliberate blind write. Named so each one can be
    /// found and reviewed.
    Any,
}

/// What [`Vfs::write_if`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteOutcome {
    /// The bytes were written. `etag` is theirs.
    Written {
        /// The etag of the bytes now at the path.
        etag: String,
    },
    /// The bytes were already there, so nothing was touched: no write and no
    /// new modification time.
    Unchanged {
        /// The etag of the bytes at the path.
        etag: String,
    },
    /// What was there did not match the [`Expect`]. Nothing was written.
    Conflict {
        /// The etag of what is there, or `None` when nothing is.
        current: Option<String>,
    },
}

impl WriteOutcome {
    /// The etag of the bytes now at the path, or `None` after a conflict.
    pub fn etag(&self) -> Option<&str> {
        match self {
            Self::Written { etag } | Self::Unchanged { etag } => Some(etag),
            Self::Conflict { .. } => None,
        }
    }
}

/// What [`Vfs::remove_if`] or [`Vfs::rename_if`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckedOutcome {
    /// The file was removed or renamed.
    Done,
    /// What was there was not the file the caller last read. It is still at
    /// its path.
    Conflict {
        /// The etag of what is there, or `None` when nothing is.
        current: Option<String>,
    },
}

/// How a backend keeps the promise of [`Vfs::write_if`], [`Vfs::remove_if`]
/// and [`Vfs::rename_if`]. A caller that needs more than a check asks
/// [`Vfs::write_if_guarantee_at`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum WriteIfGuarantee {
    /// The check and the write are one step: no other writer can come
    /// between them ([`crate::MemVfs`]).
    Atomic,
    /// Checked, then swapped with the file at the path in one step, and what
    /// came out is checked again. A write that came in between is found and
    /// put back, and the outcome is a conflict. Another program can see the
    /// new text for the moment that takes ([`crate::NativeVfs`], on a disk
    /// that can swap two files).
    SwapThenCheck,
    /// Checked, then written whole through a temp file and a rename, so no
    /// reader sees a torn file. Another process can still write between the
    /// check and the rename ([`crate::NativeVfs`], on a disk that cannot swap
    /// two files).
    CheckThenReplace,
    /// Checked, then written with [`Vfs::write_file`] ([`write_if_by_check`],
    /// [`crate::PreviewVfs`]).
    CheckThenWrite,
}

/// What the check decided before any write.
pub(crate) enum Step {
    /// Go ahead and write.
    Write,
    /// Nothing to write: this is the answer.
    Done(WriteOutcome),
}

/// The rule every backend applies: `current` is the bytes at the path, or
/// `None` when nothing is there. The check comes before the byte-identity
/// skip, so a stale caller gets a conflict even when its bytes happen to
/// match.
pub(crate) fn check(current: Option<&[u8]>, bytes: &[u8], expect: Expect<'_>) -> Step {
    let conflict = |current: Option<&[u8]>| {
        Step::Done(WriteOutcome::Conflict {
            current: current.map(etag),
        })
    };
    match (current, expect) {
        (None, Expect::Absent | Expect::Any) => Step::Write,
        (None, Expect::Etag(_)) => conflict(None),
        (Some(c), Expect::Absent) => conflict(Some(c)),
        (Some(c), Expect::Etag(tag)) if etag(c) != tag => conflict(Some(c)),
        (Some(c), Expect::Etag(_) | Expect::Any) if c == bytes => {
            Step::Done(WriteOutcome::Unchanged { etag: etag(c) })
        }
        (Some(_), Expect::Etag(_) | Expect::Any) => Step::Write,
    }
}

/// The bytes at `path`, or `None` when nothing is there. Any other error is
/// returned, so an unreadable file is never taken for an absent one.
pub(crate) fn read_current(vfs: &dyn Vfs, path: &Path) -> Result<Option<Vec<u8>>, VfsError> {
    match vfs.read_file(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.is_not_found() => Ok(None),
        Err(e) => Err(e),
    }
}

/// [`Vfs::write_if`] over [`Vfs::read_file`] and [`Vfs::write_file`]: read,
/// check, then write. For a backend with nothing better, which opts in by
/// calling this by name and reporting [`WriteIfGuarantee::CheckThenWrite`].
///
/// # Errors
///
/// What `read_file` returns other than not-found, and what `write_file`
/// returns.
pub fn write_if_by_check(
    vfs: &dyn Vfs,
    path: &Path,
    bytes: &[u8],
    expect: Expect<'_>,
) -> Result<WriteOutcome, VfsError> {
    let current = read_current(vfs, path)?;
    match check(current.as_deref(), bytes, expect) {
        Step::Done(outcome) => Ok(outcome),
        Step::Write => {
            vfs.write_file(path, bytes)?;
            Ok(WriteOutcome::Written { etag: etag(bytes) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome(current: Option<&[u8]>, bytes: &[u8], expect: Expect<'_>) -> Option<WriteOutcome> {
        match check(current, bytes, expect) {
            Step::Write => None,
            Step::Done(o) => Some(o),
        }
    }

    #[test]
    fn the_check_table() {
        let old = b"old".as_slice();
        let new = b"new".as_slice();
        let tag = etag(old);
        let conflict = |c: Option<&[u8]>| {
            Some(WriteOutcome::Conflict {
                current: c.map(etag),
            })
        };
        let unchanged = Some(WriteOutcome::Unchanged { etag: etag(old) });

        assert_eq!(outcome(None, new, Expect::Absent), None);
        assert_eq!(outcome(None, new, Expect::Any), None);
        assert_eq!(outcome(None, new, Expect::Etag(&tag)), conflict(None));

        assert_eq!(outcome(Some(old), new, Expect::Absent), conflict(Some(old)));
        assert_eq!(outcome(Some(old), old, Expect::Absent), conflict(Some(old)));
        assert_eq!(outcome(Some(old), new, Expect::Etag(&tag)), None);
        assert_eq!(outcome(Some(old), old, Expect::Etag(&tag)), unchanged);
        assert_eq!(outcome(Some(old), new, Expect::Any), None);
        assert_eq!(outcome(Some(old), old, Expect::Any), unchanged);
    }

    #[test]
    fn a_stale_etag_conflicts_even_when_the_bytes_match() {
        let stale = etag(b"older");
        assert_eq!(
            outcome(Some(b"same"), b"same", Expect::Etag(&stale)),
            Some(WriteOutcome::Conflict {
                current: Some(etag(b"same"))
            })
        );
    }
}
