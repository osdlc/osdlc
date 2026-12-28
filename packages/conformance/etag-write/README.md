# etag-write

Atomic file writes, sha256 etags and compare-and-swap: write a temp file
beside the target, fsync it, rename it over the target, and refuse a write
whose etag is stale. A reader or a crash sees the old file or the new one.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/etag-write` (reference) | TypeScript | `packages/ts/etag-write` |
| `etag-write` | Rust | `packages/rust/etag-write` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/etag-write conformance:write
```

on Linux or macOS to write its `expect` or `error`. Never write those by hand.

Each case builds what its `existing` says in a scratch directory, calls the
function, and compares the result and the file afterwards. In every section but
`write_atomic_mode`, both runners also check that a write leaves no temp file
beside the target. In `write_cas`, they check that a refused write leaves the
file as it was.

This family compares error kinds only. An `error` is `{ "kind": ... }`: the
two implementations' messages differ by design, so a case never sets
`error.message`. The kinds are the same strings on both sides:

| Kind | TypeScript | Rust |
|---|---|---|
| `changed` | `WriteConflictError`, reason `changed` | `WriteError::Conflict` |
| `exists_without_etag` | `WriteConflictError`, reason `exists-without-etag` | `WriteError::ExistsWithoutEtag` |
| `io` | any error with an `errno` code | `WriteError::Io`, `ReadError` |

## Not in the suite

- The temp file's name. TypeScript names it `.<name>.<12 hex>.tmp`, and Rust
  `.vfs-seam-<12 hex>.tmp`, with random digits. Both remove it before a write
  returns. Its length is observable: in TypeScript it is the target's file name
  plus 18 bytes, so a name over 237 bytes fails on a 255-byte limit. The
  237-byte and 255-byte file-name cases in `write_atomic` hold that edge. Rust
  skips the second one, because it writes that file. TypeScript fails on a taken
  temp name. Rust tries 65 names.
- A save by another program at the same moment as `write_cas`. Rust swaps the
  files where the disk can, so it finds that save and puts it back. Node has no
  call for that, so in TypeScript it is lost. A race has no case here; the
  tests of `etag-write` and `vfs-seam` have it.
- Whether `write_cas` writes content that is already there. TypeScript writes
  it again. Rust leaves the file and its mtime alone.
- The mode of a new file, which depends on the umask. `write_atomic_mode`
  covers the mode an overwrite keeps, on Unix only. It leaves out the sticky
  bit, which macOS refuses to set on a file.
- A file that exists but cannot be read, such as one with mode `000`. Root
  reads it anyway, so a case would differ by who runs it. A directory at the
  path stands in for it: it exists and cannot be read as a file.
- `atomicWriteAsync`, which exists only in TypeScript.
- The `mode` option. In Rust only `write_atomic_opts` takes it, and it keeps
  the `0o777` bits alone, where TypeScript also asks for setuid, setgid and
  sticky, which the system may refuse or drop.
