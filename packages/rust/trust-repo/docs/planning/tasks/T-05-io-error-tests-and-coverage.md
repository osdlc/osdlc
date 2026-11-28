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
marker, an unwritable store folder and a failing `untrust` are untested.
`.github/workflows/reports.yml` measures coverage for the whole workspace, but no figure for this
crate alone is visible.

## Approach

Add unix tests for those three cases, and show the crate's own figure from the existing reports job.

## Acceptance criteria

- [ ] The three cases have tests; the crate's own line coverage is visible.
