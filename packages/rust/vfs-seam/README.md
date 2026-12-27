# vfs-seam

A file-access trait for Rust libraries that must also run where there is no
filesystem.

A library that reads files through `std::fs` compiles for
`wasm32-unknown-unknown` and then fails at runtime, because that target has no
filesystem. vfs-seam moves the I/O behind one object-safe trait, `Vfs`. The
library takes a `&dyn Vfs`; the host decides what answers it: a disk, a tree
in memory, or a JavaScript object behind a wasm bridge.

- `Vfs`: read, list, stat, write, create, rename and remove, plus the link
  questions (`canonicalize`, `read_link`, `is_symlink`, `sees_links`) with
  defaults for a host without links.
  It is not bound by `Send` or `Sync`, so a JavaScript-backed host can
  implement it.
- `Vfs::write_if`: the compare-and-swap write. It writes only if the file is
  still the one the caller read (`Expect::Etag`, a lowercase-hex sha256 from
  `etag`) or is still absent (`Expect::Absent`). A stale write is
  `WriteOutcome::Conflict` and writes nothing; bytes already there are
  `WriteOutcome::Unchanged` and touch nothing. `write_if_guarantee` says how
  the backend keeps that promise, `write_if_guarantee_at` says it for one
  directory, and `write_if_by_check` is the plain read-check-write for a
  backend with nothing better.
- `Vfs::remove_if` and `Vfs::rename_if`: a delete and a rename that take the
  etag last read, and leave a file that has changed since.
- `NativeVfs`: `std::fs` (the `native` feature, on by default). `write_file`
  writes a temp file and renames it over the target, so no reader sees a torn
  file; `write_if` also flushes it to the drive. `write_durable` is the blind
  write with that flush, and with an exact mode if you give one. What `write_if`
  does when another program saves at the same moment is
  [below](#when-another-program-saves-at-the-same-moment).
- `MemVfs`: a tree in memory, as strict as `NativeVfs` about missing parents
  and occupied destinations. Each write moves the file's modification time, and
  a test can set one by hand. It is `Send` and `Sync`, and its `write_if` checks
  and writes under one lock.
- `Metadata`: a file's size and its modification time in nanoseconds, which
  is exact and compares exactly. `modified_ms_f64` turns it into the
  fractional milliseconds node reports as `mtimeMs`, with node's arithmetic.
  `ms_f64_to_ns` goes the other way, for a JS host that is given `mtimeMs`.
- `PreviewVfs`: wraps another `Vfs`, reads through it, and captures writes,
  renames and removals instead of doing them. A dry run reports what it
  captured. It does not see its own changes through a second path to the same
  file, such as one through a symlink.
- `Clock`, `SystemClock` (native) and `FixedClock`: the current time for a
  cache with a time-to-live, which `wasm32-unknown-unknown` cannot read
  itself.

## Install

```sh
cargo add vfs-seam
```

For `wasm32-unknown-unknown`, turn the `native` feature off:

```sh
cargo add vfs-seam --no-default-features
```

## Quick start

```rust
use std::path::Path;
use vfs_seam::{MemVfs, Vfs};

fn word_count(vfs: &dyn Vfs, path: &Path) -> vfs_seam::Result<usize> {
    let bytes = vfs.read_file(path)?;
    Ok(String::from_utf8_lossy(&bytes).split_whitespace().count())
}

let vfs = MemVfs::new();
vfs.insert("/vault/a.md", "one two three")?;
assert_eq!(word_count(&vfs, Path::new("/vault/a.md"))?, 3);
# Ok::<(), vfs_seam::VfsError>(())
```

On a native host, pass `&vfs_seam::NativeVfs` instead.

A write that must not lose someone else's edit:

```rust
use std::path::Path;
use vfs_seam::{Expect, MemVfs, Vfs, WriteOutcome};

let vfs = MemVfs::new();
vfs.insert("/vault/a.md", "draft")?;
let seen = vfs_seam::etag(b"draft");

vfs.insert("/vault/a.md", "edited elsewhere")?;
let saved = vfs.write_if(Path::new("/vault/a.md"), b"mine", Expect::Etag(&seen))?;
assert!(matches!(saved, WriteOutcome::Conflict { .. }));
# Ok::<(), vfs_seam::VfsError>(())
```

## When another program saves at the same moment

`NativeVfs::write_if` checks the file, swaps a temp file with it, and checks
what came out. On Linux and macOS the swap is one step. On Windows nothing is
at the path for a moment.

- **Another program saved in between.** Its text goes back to the path, and you
  get `WriteOutcome::Conflict`. You still have your own text, so you can read
  the file, merge, and try again.
- **A file you expected to be absent has appeared.** It stays, and is a conflict
  too.
- **Other programs saved twice in that moment**, or a new file took the place.
  Then a text can have no place to go back to. You get an error, and
  `VfsError::kept` names the file that has it.

Programs that use this crate take turns for the swap, by a lock on the
directory, so they do not meet in that moment. When
something else keeps the directory locked, a write goes on without the lock after
about two seconds. On Windows only the writers of one process take turns.

`remove_if` and `rename_if` move the file first, check it, and move it back if
it is not the one you read.

```rust
use vfs_seam::{CheckedOutcome, NativeVfs, Vfs, etag};

let dir = tempfile::tempdir()?;
let note = dir.path().join("a.md");
NativeVfs.write_file(&note, b"edited elsewhere")?;

// The delete was decided on an older text, so the file stays.
let removed = NativeVfs.remove_if(&note, &etag(b"draft"))?;
assert!(matches!(removed, CheckedOutcome::Conflict { .. }));
assert!(NativeVfs.exists(&note));
# Ok::<(), Box<dyn std::error::Error>>(())
```

What it does not cover:

- **A disk that cannot swap two files**, such as most network drives, FAT, and
  on Windows a path over 259 characters. There the file is checked right before
  the rename, and a save between the two is lost.
  `write_if_guarantee_at(dir)` answers `SwapThenCheck` or `CheckThenReplace`. It
  finds out with two temp files in `dir`, so ask once.
- **A program that keeps the old file open** and writes to it after the save has
  finished. That write is lost, as with any save that replaces the file. One it
  makes during the save is found.
- **A crash in the moment between the swap and the second check.** The other
  program's text can then be in a `.vfs-seam-*.tmp` file beside the note.
- For the moment between the swap and a conflict, other programs see your text.

## Stability

This is a 0.x crate. Breaking changes are possible between minor versions and
are listed in the [changelog](CHANGELOG.md).

## Platforms

Linux, macOS and Windows with the `native` feature, and
`wasm32-unknown-unknown` without it. The dependencies are `sha2` and
`thiserror`, and for `native` also `rustix` on Linux and Apple systems
and `winsafe` on Windows. The minimum supported Rust version is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
