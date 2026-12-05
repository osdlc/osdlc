---
id: T-04
type: task
state: open
created: 2026-11-28
---

# T-04: Add an example for each stable item and run the README as a doc-test

## Goal

Every stable item has an example that imports only `command_seam::`, and the README snippets are
checked.

## Today

`examples/run.rs` is the only example. `src/lib.rs` does not include `README.md` as a doc-test, so
the README snippets can drift.

## Approach

Add examples for the items `run.rs` does not cover (the checked form, the fake runner, `which`,
quoting, process groups, signal forwarding), take README snippets from them, and include the README
in a `#[cfg(doctest)]` doc item as `trust-repo` does.

## Acceptance criteria

- [ ] Each stable item appears in an example; `cargo test --doc` runs the README.
