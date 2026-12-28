# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.3](https://github.com/osdlc/osdlc/compare/vfs-seam/v0.3.2...vfs-seam/v0.3.3) - 2026-12-28

### Other

- Say how long a write waits for a locked folder
- Let writers in other folders go on while one waits for a folder's lock
- Take turns between processes, name a stranded file on Windows, and pass the kept file on
- vfs-seam, etag-write: find and keep a save made during a checked write

## [0.3.2](https://github.com/osdlc/osdlc/compare/vfs-seam/v0.3.1...vfs-seam/v0.3.2) - 2026-12-25

### Other

- a preview answers as the real run does

### Changed

- `MemVfs` and `PreviewVfs` give the error kinds `std::fs` does for a directory
  read or written as a file (`IsADirectory`, was `AlreadyExists` or `NotFound`)
  and for a file listed as a directory (`NotADirectory`, was `NotFound`).
- `NativeVfs`, `MemVfs` and `PreviewVfs` refuse to move or remove the root, `.`
  and `..` with `InvalidInput`. `NativeVfs` emptied the current directory for
  `remove(".")` before it failed.

### Fixed

- `PreviewVfs` answers as the real run does in more cases:
  - A rename of a directory with a symlink to a directory, a dangling symlink
    or an unreadable file in it is no longer refused. It no longer reads the
    files it moves.
  - What a rename moved keeps its modification time, and a symlink is still a
    symlink at its new path (`is_symlink`, `metadata`, `read_link`).
  - `read_link` no longer gives the text of a link the run removed or wrote
    over.
  - A dangling symlink can be renamed and removed, and is in the way of a
    rename and of `create_dir_all`.
  - `create_dir_all` leaves the directories that are already there as they
    are. A symlinked one was listed as a directory, so a walk went into it.
  - A write to a symlink that points to a directory replaces the link.
  - A directory that cannot be listed is a directory, not a file.
  - A bare file name (`a.md`) and `.` work over `NativeVfs`.
  - Reading, or a `write_if` on, a directory the preview created is an error,
    where `write_if` with `Expect::Etag` gave a conflict.
- `normalize` keeps a `..` that has nothing in front of it to take: `../a` is
  `../a`, where it was `a`. So `MemVfs`, `PreviewVfs` and the default
  `canonicalize` no longer answer for a file in the wrong directory.
- `MemVfs` takes a bare file name, and the root and `.` always exist. `insert`
  of one failed with `NotFound`.
- `MemVfs`: a write moves the modification time also when `set_modified_ns` had
  set it to the time that write would have had.
- `NativeVfs::read_dir` returns the error when a listing breaks off, not the
  entries it had read so far.
- `NativeVfs::rename` names the destination in the error when the destination's
  parent directory is missing. It named the source.

## [0.3.1](https://github.com/osdlc/osdlc/compare/vfs-seam/v0.3.0...vfs-seam/v0.3.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.3.0] - 2026-11-29

A compare-and-swap write on the trait, and an in-memory backend a server can
share.

### Added

- `Vfs::write_if(path, bytes, expect)` writes only if what is at `path`
  matches `expect`: `Expect::Absent` (create only), `Expect::Etag(tag)` (the
  file the caller read) or `Expect::Any` (a deliberate blind write). It
  returns `WriteOutcome::Written { etag }`, `Unchanged { etag }` when the
  bytes are already there (nothing is touched, not even the modification
  time), or `Conflict { current }` when what is there does not match. An
  `Expect::Etag` with nothing at the path is a conflict.
- `Vfs::write_if_guarantee()` says how a backend keeps that promise:
  `WriteIfGuarantee::Atomic` (`MemVfs`), `CheckThenReplace` (`NativeVfs`) or
  `CheckThenWrite` (`PreviewVfs`, and `write_if_by_check`).
- `write_if_by_check(vfs, path, bytes, expect)`: read, check, then
  `write_file`, for a backend with nothing better (a JavaScript bridge).
- `etag(bytes)`: lowercase-hex sha256, the one etag definition. It is the
  same as `etag-write`'s, which will re-export it.
- `NativeVfs::write_if` checks, then writes a temp file, flushes it, renames
  it over the target and flushes the directory: the procedure `etag-write`'s
  `write_atomic` uses.

### Changed

- **Breaking:** `write_if` and `write_if_guarantee` are required methods, so
  every implementation of `Vfs` must add them. A wrapper delegates to the
  backend it wraps; a backend with nothing better calls `write_if_by_check`.
- `MemVfs` is `Send` and `Sync`: its tree is behind a `Mutex` and its clock
  is an `AtomicI64`. Its API is unchanged.
- `NativeVfs::write_file` writes a temp file beside the target and renames it
  over the target, so a reader never sees a torn file. It is not flushed to
  the drive (on macOS a flush costs milliseconds), so a power cut can still
  lose it. The file's `0o777` mode bits are kept (the read-only flag on
  Windows). Unlike `std::fs::write`, a symlink at the target is replaced by a
  regular file rather than written through, and a hard link to the target no
  longer sees the new bytes. On Unix the new file belongs to the writing
  process, loses the setuid, setgid and sticky bits, extended attributes and
  ACLs, and a read-only target in a writable directory is replaced rather
  than refused. The temp file is `.vfs-seam-<pid>-<n>.tmp` in the target's
  directory, which must be writable.
- New dependency: `sha2`.

## [0.2.1](https://github.com/osdlc/osdlc/compare/vfs-seam/v0.2.0...vfs-seam/v0.2.1) - 2026-11-08

### Other

- ms_f64_to_ns turns a JS mtimeMs into nanoseconds ([#647](https://github.com/osdlc/osdlc/pull/647))

## [0.2.0] - 2026-11-04

Modification times are whole nanoseconds, so a cache can stamp a file
exactly and still match the fractional `mtimeMs` a JavaScript tool reports.

### Changed

- `Metadata::modified_ms: Option<i64>` (milliseconds) is now
  `Metadata::modified_ns: Option<i64>` (nanoseconds since the epoch).
  `Metadata::file` and `Metadata::dir` are now `Metadata::file_ns` and
  `Metadata::dir_ns`, and take nanoseconds, so a caller that passed
  milliseconds fails to compile instead of reporting 1970. A host with only
  milliseconds multiplies by 1,000,000. A time outside what an `i64` of
  nanoseconds holds (before 1677 or after 2262) is `None`.
- `MemVfs::set_modified(path, ms)` is now `MemVfs::set_modified_ns(path,
  ns)`. Each write still moves a file's time by one whole millisecond.

### Added

- `Metadata::modified_ms` (whole milliseconds, rounded down) and
  `Metadata::modified_ms_f64` (node's `statSync().mtimeMs`, to the last bit).
- `ns_to_ms` and `ns_to_ms_f64`, the two conversions.

## [0.1.0] - 2026-11-04

First release. The file-access trait moved out of skillwright's
`tradecraft-core`, so the vault crates and skillwright share one.

### Added

- `Vfs`, an object-safe file-access trait with no `Send` or `Sync` bound:
  `read_file`, `read_dir`, `exists`, `metadata`, `is_executable`,
  `write_file`, `create_dir_all`, `set_executable`, `rename`, `remove`, and
  `canonicalize`, `read_link`, `is_symlink` and `sees_links` with defaults.
- `Metadata` (`len`, `modified_ms`, `is_dir`, `is_symlink`) and `DirEntry`.
- `NativeVfs` (`std::fs`, behind the default `native` feature), `MemVfs` (in
  memory, with `insert` and `set_modified` for tests) and `PreviewVfs` (captures
  writes as `PreviewWrite` and renames and removals as `PlannedOp`).
- `VfsError`, the one error every implementation returns, with the path and
  an `io::ErrorKind`.
- `Clock`, `SystemClock` (native) and `FixedClock`.
- `normalize`, the lexical `.` and `..` folding the default `canonicalize`
  uses.
