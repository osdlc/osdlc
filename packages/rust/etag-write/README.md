# etag-write

Atomic file writes, sha256 etags and compare-and-swap for Rust.

A plain `fs::write` truncates the file and then writes it. A reader that opens
the file in between can see a truncated file, and a crash in between can leave
one on disk. When a person and a program edit the same file, a program that
writes without checking can also throw away whatever the person saved since the
program read it.

It is for programs that rewrite files that people or other programs also edit:
notes, config files, state files.

- `write_atomic` writes a temp file in the same directory, fsyncs it, renames
  it over the target and then fsyncs the directory (not on Windows, which
  cannot open a directory as a file).
- `write_cas` takes the etag you read and refuses the write if the file
  changed since then, or if the file exists and you sent no etag. A save by
  another program in the middle of the write is found too, on a disk that can
  swap two files.
- `write_if_changed` skips the write when the bytes are the same, so the
  mtime does not change and file watchers and mtime-keyed caches are not
  triggered.
- `etag` and `etag_of_file` give the lowercase hex sha256 of bytes or a file.

It works on bytes and paths only. It knows nothing about file formats.

## Install

```sh
cargo add etag-write
```

## Quick start

```rust
use etag_write::{WriteError, etag_of_file, write_cas};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("note.md");

    // Create: the file is absent and no etag is sent.
    write_cas(&path, b"first draft", None)?;

    // Read the etag, then write with it.
    let seen = etag_of_file(&path)?.expect("the file exists");
    write_cas(&path, b"second draft", Some(&seen))?;

    // Writing again with the old etag is refused: the file changed.
    match write_cas(&path, b"stale edit", Some(&seen)) {
        Err(WriteError::Conflict { .. }) => { /* re-read, merge, try again */ }
        other => panic!("expected a conflict, got {other:?}"),
    }
    Ok(())
}
```

The example uses the `tempfile` crate for a scratch directory; any path works.
It runs as a doc-test.

`examples/counter.rs` shows the full read, change, write and retry loop. Run
it with `cargo run --example counter`.

## What a reader and a crash see

These are the guarantees, and how far the tests go:

- Until the rename, the target keeps its old bytes, and the temp file already
  holds all of the new ones.
- The rename then swaps the name in one step. On a local POSIX file system,
  `rename` is atomic, so a reader that opens the path sees the old file or the
  new one. That last step is the operating system's guarantee. No test here can
  show it.
- If the rename or any step before it fails, the target is untouched and the
  temp file is removed. A temp file that cannot be removed stays, and the error
  is still the one that failed the write. Parent directories the write created
  stay. A crash before the rename also leaves the target untouched, but it can
  leave the temp file behind.
- The temp file is fsynced before the rename, and the directory after it
  (except on Windows, which skips the directory fsync), so that the new bytes
  and the rename survive a power cut. That depends on the operating system
  and the disk honouring fsync. No test covers it.

## The compare-and-swap rules

| on disk | etag sent | result |
|---|---|---|
| exists | matches | write |
| exists | differs | `WriteError::Conflict` |
| exists | none | `WriteError::ExistsWithoutEtag` |
| absent | none | create |
| absent | some | create (the file was deleted since it was read) |
| unreadable | any | `WriteError::Io`, never treated as absent |

`etag_of_file` follows the same rule: a missing file is `Ok(None)`, and any
other read error is a `ReadError`. `ReadError` carries the path and the
underlying `io::Error`. Reads and writes have separate error types: `ReadError`
for `etag_of_file`, `WriteError` for the write functions.

## Behaviour to know

- **Permissions.** Overwriting a file keeps its permissions: the Unix `0o777`
  mode bits, or the read-only flag on Windows. The setuid, setgid and sticky
  bits are dropped, because the new file has a new owner. Owner and group are
  not copied. A new file gets the same mode `fs::write` would give it: `0o666`
  less the umask on Unix. So does a target that is not a regular file, or whose
  metadata cannot be read. On Unix the temp file is created with the kept mode,
  so an owner-only file's new content is never readable by others mid-write.
- **Temp files** are named `.vfs-seam-<12 hex>.tmp` in the target's directory.
  The name does not depend on the target's, so any file name the disk takes can
  be written. The digits are random. If a name is taken, a new one is tried, up
  to 65 names in all.
- **An exact mode.** `write_atomic_opts(path, bytes, &AtomicWriteOptions::default().mode(0o600))`
  gives the file exactly that mode, new or overwritten, whatever the umask and
  the old file's mode. Only the `0o777` bits are used: setuid, setgid and
  sticky are dropped without an error. The temp file is created with it. The
  mode is ignored off Unix.
- **Parent directories** are created as needed.
- **Symlinks.** The rename replaces a symlink at the target path with a
  regular file. It does not write through the link. The new file takes the
  mode of the file the link pointed to, or a new file's mode when the link is
  dangling.
- **Content that is already there** is left alone by `write_cas` and
  `write_if_changed`, so the file's mtime does not change.
- **A save by another program at the same moment.** `write_cas` checks the file,
  swaps the new one in, and checks what came out. Programs that use this crate
  take turns for that (on Windows, only the writers of one process). If another program saved in
  between, that text goes back and the result is `WriteError::Conflict`. For
  that moment other programs see your text. It needs a disk that can swap two
  files: the usual ones of Linux, macOS (APFS) and Windows (NTFS). On others,
  such as a network drive or FAT, the file is checked right before the rename,
  and a save between the two is lost. `Vfs::write_if_guarantee_at` in `vfs-seam`
  tells which one a directory gets.
- **It is not a lock.** When other programs save twice in that same moment, one
  text can have no place to go back to. The result is then `WriteError::Kept`,
  which names the file that text is in. A crash in that moment can leave
  the other program's text in a `.vfs-seam-*.tmp` file. A program that keeps the
  old file open and writes to it after the save has finished loses that write.

## Which test shows what

| Claim | Test |
|---|---|
| Target keeps its old bytes until the rename; temp file holds all the new ones | `the_temp_file_is_whole_and_the_target_is_untouched` in `vfs-seam` |
| A failed rename leaves the target untouched and no temp file (end to end) | `a_failed_rename_removes_the_temp_file` |
| A failed write, set-permissions or sync removes the temp file (through the guard: the guard is tested alone, and it is armed before those calls, but no test makes them fail) | `the_temp_file_is_whole_and_the_target_is_untouched`, `a_disarmed_guard_removes_nothing` in `vfs-seam` |
| No temp file is left after a write | `atomic_write_creates_parents_and_leaves_no_temp_files` |
| Parent directories are created | `atomic_write_creates_parents_and_leaves_no_temp_files` |
| A bare name such as `x.md` is written in the current directory | `a_bare_name_is_written_in_the_current_directory` |
| A parent path that is a file is an error | `a_parent_that_is_a_file_is_an_io_error` |
| Overwriting keeps the mode | `an_overwrite_keeps_the_old_file_mode` |
| Overwriting drops setuid | `an_overwrite_drops_the_setuid_bit` |
| A new file gets the `fs::write` mode | `a_new_file_gets_the_same_mode_as_fs_write` |
| A given mode is exact, new or overwritten | `a_given_mode_is_the_exact_mode_new_or_overwritten` |
| A given mode's setuid, setgid and sticky bits are dropped | `a_given_mode_drops_setuid_setgid_and_sticky` |
| The longest file name a disk takes is written | `a_file_name_of_255_bytes_is_written` |
| A save by another program during a checked write is never lost | `a_save_by_another_program_during_a_checked_write_is_never_lost`, and the tests of `vfs-seam` |
| `write_cas` leaves content that is already there alone | `cas_leaves_content_that_is_already_there_alone` |
| A symlink is replaced, not written through, and takes its target's mode | `a_symlink_at_the_target_is_replaced_not_written_through` |
| A dangling symlink is replaced, with a new file's mode | `a_dangling_symlink_is_replaced_and_gets_a_new_files_mode` |
| Compare-and-swap rules, rows 1 to 6 | `cas_rejects_a_stale_etag_and_accepts_a_fresh_one`, `cas_rejects_a_blind_overwrite`, `cas_creates_when_absent_and_no_etag_is_sent`, `cas_creates_when_the_file_was_deleted_under_us`, `cas_refuses_to_overwrite_an_unreadable_file` |
| `etag_of_file` on a missing and an unreadable file | `etag_of_file_is_none_for_a_missing_file`, `etag_of_file_is_an_error_for_an_unreadable_file` |
| `ReadError` carries the path | `read_error_carries_the_path_and_names_it_in_the_message`, `etag_of_file_is_an_error_for_an_unreadable_file` |
| `write_if_changed` skips identical bytes and leaves mtime alone | `write_if_changed_skips_identical_content` |
| An unreadable file is never replaced by `write_if_changed` | `write_if_changed_refuses_to_overwrite_an_unreadable_file` |
| Etags are lowercase hex sha256 | `etag_is_hex_sha256` |

The tests that need Unix modes or symlinks run on Unix only. Coverage is not
measured.

## Platforms

The code uses the standard library, `thiserror` and `vfs-seam`, and is written
for Linux, macOS and Windows. CI runs the tests on all three. The directory
fsync is skipped where a directory cannot be opened as a file, which is the case
on Windows.

Minimum supported Rust version: 1.89, checked by running the tests on 1.89.

## When not to use it

- You need a lock, or several files changed together as one transaction.
- The file is on a network file system where `rename` is not atomic.
- The file is large and rewritten often. Every write writes the whole file.
  `write_cas` also reads and hashes the old one and hashes the new one, and
  `write_if_changed` also reads the old one.
- You only need atomic replace with no etag check. `atomic-write-file` or
  `tempfile`'s `persist` are smaller.

## Compared with other crates

| | `etag-write` | `atomicwrites` | `atomic-write-file` | `tempfile` (`persist`) |
|---|---|---|---|---|
| Atomic replace via temp file and rename | yes | yes | yes | yes |
| Etag of a file (sha256) | yes | no | no | no |
| Refuses a write if the file changed since it was read | yes | no | no | no |
| Finds a save made during the write, where the disk can | yes | no | no | no |
| Skips a write of identical bytes | yes | no | no | no |
| Write API | bytes in one call | closure over a `File` | `File`-like writer | write a `NamedTempFile`, then `persist` it |

This comparison is from each crate's documentation. Pick one of the others when
you stream a large file or only need atomic replace. Pick `etag-write` when more
than one writer edits the same file and a lost update matters.

## Twin

`@osdlc/etag-write` is the TypeScript implementation. Both run one conformance
suite, `packages/conformance/etag-write/suite.json` in the repository, so they
agree on every case in it, but for a file name over 237 bytes, which only this
one writes. Node cannot swap two files, so the TypeScript `writeCas` still loses
a save made between its check and its rename. No case covers the `mode` option, and there they
differ: the TypeScript package also sets the setuid, setgid and sticky bits, and
takes `mode` in `writeCas` and `writeIfChanged` too. Here it is
`AtomicWriteOptions::mode`, only `write_atomic_opts` takes it, and only its
`0o777` bits are used. `atomicWriteAsync` has no Rust counterpart.

## Stability

The crate stays on 0.x for now. The nine public
items (`etag`, `etag_of_file`, `write_atomic`, `write_atomic_opts`,
`AtomicWriteOptions`, `write_cas`, `write_if_changed`, `WriteError` and
`ReadError`) are each marked "stable in 0.x" in their docs:
they are not expected to change. `WriteError` is `#[non_exhaustive]`, so a
later release can add a variant without a breaking change. `ReadError` is
`#[non_exhaustive]` too.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
