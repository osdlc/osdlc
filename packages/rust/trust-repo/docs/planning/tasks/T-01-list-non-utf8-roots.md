---
id: T-01
type: task
state: done
created: 2026-11-28
---

# T-01: Make list agree with is_trusted for non-UTF-8 roots

## Goal

`list` returns every root `is_trusted` accepts.

## Today

`TrustStore::trust` writes the root's raw bytes (`as_encoded_bytes`) to the marker, but `read_grant`
in `src/lib.rs` reads them with `String::from_utf8_lossy`, so `list` returns a different path for a
root that is not valid UTF-8, and its marker-name check can then skip the grant.

## Approach

Read the stored root as bytes (on unix, `OsStr::from_bytes`) and add a unix test that trusts a root
with a non-UTF-8 name and finds it in `list()`. Skip the test on a file system that refuses the name
(macOS does).

## Acceptance criteria

- [x] The test passes on Linux; the signature of `list` is unchanged.

## Done

- `list` compares the bytes a marker holds with its name (`granted_root` in `src/lib.rs`), so it
  also returns a root that holds a line break or ends in whitespace.
- `a_root_that_is_not_utf_8_is_listed` in `src/tests.rs` runs on Linux only.
