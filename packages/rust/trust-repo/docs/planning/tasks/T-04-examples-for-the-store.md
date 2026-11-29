---
id: T-04
type: task
state: open
created: 2026-11-28
---

# T-04: Add a store example

## Goal

Every stable item has a runnable example.

## Today

`examples/gate.rs` is the only example; `TrustStore::dir`, `resolve_root`, `marker_path`,
`is_trusted`, `untrust` and `list` are not shown outside the tests.

## Approach

Add `examples/store.rs` importing only `trust_repo::`, and take README snippets from it.

## Acceptance criteria

- [ ] The example builds in CI and covers the items above.
