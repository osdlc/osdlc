//! vfs-walk — walk a folder tree through a [`vfs_seam::Vfs`].
//!
//! [`vfs_seam::Vfs::read_dir`] lists one folder. This crate is the recursion
//! above it, so every host (a disk, a test's in-memory tree, a wasm bridge)
//! walks by the same rules instead of each keeping its own copy.
//!
//! It knows nothing about Markdown or vaults. The caller passes its rules in:
//!
//! - [`WalkOptions::skip_names`] and [`WalkOptions::prune_dirs`] drop entries
//!   by name, such as `.DS_Store` or `node_modules`.
//! - [`WalkOptions::filter`] decides each file and folder by its relative
//!   path, before any stat. A rule such as a vault's excluded files gets in
//!   here.
//! - [`WalkOptions::symlinks`] lists, skips or refuses symlinks. A symlinked
//!   folder is never entered, unless it is the one the walk starts in.
//! - [`WalkOptions::errors`]: when a folder cannot be listed or a file cannot
//!   be statted, carry on, carry on and report it, or fail the walk. When the
//!   walk carries on, the file is listed with size 0 and no time.
//!
//! Each [`Entry`] carries the size and modification time (in nanoseconds)
//! from the one stat the walk makes. [`stat`] has the time helpers, including Node's
//! `statSync()` millisecond floats for native callers.
//!
//! A walk lists files. [`empty_dirs`] lists the folders that hold nothing, which
//! a walk of files leaves no trace of.
//!
//! # Order
//!
//! Depth first, and by name within each folder as a `String` (byte order).
//! That is a stability guarantee, not a collation: the same tree always
//! yields the same sequence.
//!
//! # wasm
//!
//! The crate has no features and does no I/O of its own, so it builds for
//! `wasm32-unknown-unknown` as long as `vfs-seam`'s `native` feature is off.

pub mod stat;
pub mod walk;

pub use stat::{created_ms, modified_ms, modified_ns, ms_since_epoch, mtime_ms};
pub use vfs_seam;
pub use walk::{
    Candidate, Entry, Errors, Filter, Symlinks, Target, WalkError, WalkOptions, WalkOutcome,
    empty_dirs, link_target, walk, walk_subtree,
};
