//! vfs-seam — the file-access trait a library takes instead of `std::fs`.
//!
//! A library that reads a folder of files through `std::fs` cannot run where
//! there is no filesystem. `wasm32-unknown-unknown` is the case that matters:
//! every `std::fs` call compiles there and then fails at runtime. Taking I/O
//! as a `&dyn Vfs` parameter moves that failure to the host boundary, where
//! a host answers out of whatever it has: a disk, a tree in memory, or a
//! JavaScript object such as Obsidian's `Vault` API.
//!
//! # A trait object, not a generic
//!
//! Callers take `&dyn Vfs`, not `V: Vfs`. Object safety is a requirement: a
//! wasm bridge holds one implementation backed by a table of JS callbacks, so
//! making every public function generic over it costs a type parameter and
//! buys nothing. The trait is not bound by `Send` or `Sync` either, because
//! a JavaScript-backed host is neither. [`NativeVfs`] and [`MemVfs`] are
//! both, so a server can hold one as `Arc<dyn Vfs + Send + Sync>`.
//!
//! # The method set
//!
//! Twelve required methods: reads ([`Vfs::read_file`], [`Vfs::read_dir`],
//! [`Vfs::exists`], [`Vfs::metadata`], [`Vfs::is_executable`]), writes
//! ([`Vfs::write_file`], [`Vfs::create_dir_all`], [`Vfs::set_executable`],
//! [`Vfs::rename`], [`Vfs::remove`]), and the compare-and-swap write
//! ([`Vfs::write_if`], [`Vfs::write_if_guarantee`]). `rename` and `remove`
//! are the two mutations an atomic swap is made of.
//!
//! The rest have defaults, so they cost no host anything.
//! [`Vfs::canonicalize`], [`Vfs::read_link`], [`Vfs::is_symlink`] and
//! [`Vfs::sees_links`] are the questions only a real filesystem can answer
//! about links. A host that cannot resolve links inherits the lexical answer.
//! [`Vfs::remove_if`] and [`Vfs::rename_if`] are the checked delete and rename,
//! and [`Vfs::write_if_guarantee_at`] is the guarantee for one directory.
//!
//! # Three implementations
//!
//! [`NativeVfs`] is `std::fs` (the `native` feature, on by default).
//! [`MemVfs`] is a tree in memory. [`PreviewVfs`] wraps one of the others,
//! passes reads through, and captures mutations (writes as bytes, renames and
//! removals as a [`PlannedOp`] list), which is how a dry run classifies what
//! it would do without doing it.
//!
//! # Compare-and-swap writes
//!
//! [`Vfs::write_if`] writes only if the file is still the one the caller
//! read, named by its [`etag`] (lowercase-hex sha256), or is still absent
//! ([`Expect`]). A stale write is a [`WriteOutcome::Conflict`] and writes
//! nothing, so a program never discards what a person typed since it read
//! the file. Bytes already there are [`WriteOutcome::Unchanged`] and touch
//! nothing.
//!
//! Each backend states how it keeps that promise ([`WriteIfGuarantee`]).
//! [`MemVfs`] checks and writes under one lock. [`NativeVfs`] checks, swaps a
//! flushed temp file with the target in one step, and checks what came out.
//! When another program saved in between, its text is swapped back and the
//! outcome is a conflict. On a disk that cannot swap two files it renames over
//! the target instead, and a save between the check and the rename is lost:
//! [`Vfs::write_if_guarantee_at`] says which of the two a directory gets. A
//! backend with nothing better calls [`write_if_by_check`].
//!
//! [`Vfs::remove_if`] and [`Vfs::rename_if`] do the same for a delete and a
//! rename.
//!
//! ```
//! use std::path::Path;
//! use vfs_seam::{Expect, MemVfs, Vfs, WriteOutcome};
//!
//! let vfs = MemVfs::new();
//! vfs.insert("/v/note.md", "v1")?;
//! let seen = vfs_seam::etag(b"v1");
//!
//! let note = Path::new("/v/note.md");
//! let saved = vfs.write_if(note, b"v2", Expect::Etag(&seen))?;
//! assert!(matches!(saved, WriteOutcome::Written { .. }));
//!
//! // The same etag again is stale now.
//! let stale = vfs.write_if(note, b"v3", Expect::Etag(&seen))?;
//! assert!(matches!(stale, WriteOutcome::Conflict { .. }));
//! assert_eq!(vfs.read_file(note)?, b"v2");
//! # Ok::<(), vfs_seam::VfsError>(())
//! ```
//!
//! # Directory listings, not a walker
//!
//! [`Vfs::read_dir`] lists one directory. Recursion lives above the seam (in
//! `vfs-walk`, and in `markdown-vault-fs` for a vault), so the traversal rules
//! are the same on every host rather than something each bridge reimplements.
//!
//! # Time
//!
//! [`Metadata::modified_ns`] is a file's modification time in whole
//! nanoseconds, so a cache can stamp a file exactly and still derive the
//! fractional milliseconds a JavaScript tool compares ([`ns_to_ms_f64`]).
//! A JS host turns the `mtimeMs` it is given back into nanoseconds with
//! [`ms_f64_to_ns`].
//!
//! [`Clock`] is the same idea for the current time, which a cache with a
//! time-to-live needs and `wasm32-unknown-unknown` cannot read.
//! [`SystemClock`] (native) reads the system clock; [`FixedClock`] is moved
//! by hand in tests.
//!
//! # Features
//!
//! - `native` (default): [`NativeVfs`] and [`SystemClock`]. Leave it off for
//!   `wasm32-unknown-unknown`; the rest of the crate uses no `std::fs`.

#[cfg(all(doctest, feature = "native"))]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

#[cfg(feature = "native")]
mod atomic;
mod clock;
#[cfg(feature = "native")]
mod disk;
mod error;
#[cfg(feature = "native")]
mod native;
mod vfs;
mod write_if;

#[cfg(feature = "native")]
pub use clock::SystemClock;
pub use clock::{Clock, FixedClock};
pub use error::{Result, VfsError};
#[cfg(feature = "native")]
pub use vfs::NativeVfs;
pub use vfs::{
    DirEntry, MemVfs, Metadata, PlannedOp, PreviewVfs, PreviewWrite, Vfs, ms_f64_to_ns, normalize,
    ns_to_ms, ns_to_ms_f64,
};
pub use write_if::{
    CheckedOutcome, Expect, WriteIfGuarantee, WriteOutcome, etag, write_if_by_check,
};
