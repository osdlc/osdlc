# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.1](https://github.com/osdlc/osdlc/compare/vfs-walk/v0.4.0...vfs-walk/v0.4.1) - 2026-12-31

### Other

- Say what empty_dirs does with a linked start, and test a folder it cannot list
- list empty folders

## [0.4.0] - 2026-12-27

### Added

- `Symlinks::Inside` lists a symlink only when it leads to a file inside the
  walk's root. It leaves out one that leads out of the root or to a folder,
  that dangles or loops, or that the host cannot resolve.
- `link_target` says where one symlink leads, relative to the root, and the
  file's size.

### Changed

- **Breaking:** `Symlinks` has the new variant `Inside`, and `Entry` the new
  field `target`. A `match` on the first and a literal of the second need it.
  The default policy is still `List`.

## [0.3.2](https://github.com/osdlc/osdlc/compare/vfs-walk/v0.3.1...vfs-walk/v0.3.2) - 2026-12-25

### Other

- walk deep trees without overflowing the stack

### Fixed

- A deep tree no longer overflows the stack. It aborted the process at about
  2,000 nested folders in a debug build, and between 4,000 and 8,000 in a
  release build, on a 2 MiB stack.
- `walk_subtree` drops `.` segments in `sub`, as it does empty ones. `./a`
  named entries `./a/x`, so they did not match those of a walk of `a` or of the
  whole tree.
- `stat::ms_since_epoch`, and with it `mtime_ms` and `created_ms`, gives Node's
  float to the last bit for times before 1970 too.
- The docs say what the code does: the folder a walk starts in is entered even
  when it is a symlink, a file that cannot be statted is listed with size 0,
  `walk` drops the errors `Errors::Report` records, and `created_ms` falls back
  to the modification time and not to `ctimeMs`.

## [0.3.1](https://github.com/osdlc/osdlc/compare/vfs-walk/v0.3.0...vfs-walk/v0.3.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.3.0] - 2026-11-29

### Changed

- **Breaking:** built on `vfs-seam` 0.3, whose `Vfs` trait gains the required
  `write_if` and `write_if_guarantee` methods. A caller passes a `vfs-seam`
  0.3 `Vfs`; a caller's own `Vfs` implementation adds the two methods (a
  wrapper delegates them to the backend it wraps). Nothing else changed.

## [0.2.1](https://github.com/osdlc/osdlc/compare/vfs-walk/v0.2.0...vfs-walk/v0.2.1) - 2026-11-08

### Other

- updated the following local packages: vfs-seam

## [0.2.0] - 2026-11-04

Built on `vfs-seam` 0.2, whose modification times are nanoseconds.

### Changed

- `Entry::mtime_ms: Option<i64>` is now `Entry::mtime_ns: Option<i64>`,
  nanoseconds since the epoch.

### Added

- `Entry::mtime_ms` (whole milliseconds) and `Entry::mtime_ms_f64` (node's
  `mtimeMs`).
- `stat::modified_ns(vfs, path)`. `stat::modified_ms` still returns whole
  milliseconds.

## [0.1.0] - 2026-11-04

First release. The general walk moved out of `markdown-vault-fs`, so code
that only walks files does not depend on vault rules.

### Added

- `walk(vfs, root, opts)` and `walk_subtree(vfs, root, sub, opts)`: a
  depth-first walk through a `vfs-seam` `Vfs`, sorted by name within each
  folder.
- `WalkOptions`: `skip_names`, `prune_dirs`, `filter` (the caller's test on
  each file and folder, asked before any stat), `symlinks` (`Symlinks::List`,
  `Skip` or `Refuse`) and `errors` (`Errors::Skip`, `Report` or `Propagate`).
- `Entry` (`rel`, `abs`, `size`, `mtime_ms`, `is_symlink`), `WalkOutcome`
  (entries and the errors skipped under `Errors::Report`) and `WalkError`
  (`Symlink`, `Io`).
- `stat`: `modified_ms(vfs, path)`, and `ms_since_epoch`, `mtime_ms` and
  `created_ms` for Node's `statSync()` millisecond floats, moved from
  `markdown-vault-fs`.
