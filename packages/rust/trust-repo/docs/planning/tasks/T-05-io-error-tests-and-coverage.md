---
id: T-05
type: task
state: open
created: 2026-11-28
---

# T-05: Test the TrustError::Io paths and report coverage

## Goal

The failure paths are tested and coverage is visible.

## Today

`src/tests.rs` reaches `TrustError::Io` only through a store folder that is a file. An unreadable
marker, an unwritable store folder and a failing `untrust` are untested, and CI reports no coverage.

## Approach

Add unix tests for those three cases, run `cargo llvm-cov -p trust-repo` in CI and publish the
figure.

## Acceptance criteria

- [ ] The three cases have tests; CI reports line coverage.
