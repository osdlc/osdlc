---
id: T-05
type: task
state: open
created: 2026-11-28
---

# T-05: Report test coverage

## Goal

The crate's own line coverage is visible.

## Today

`.github/workflows/reports.yml` runs `cargo llvm-cov` over the whole Rust workspace and totals
coverage with octocov, so this crate is measured, but only as part of one workspace figure. No
figure for this crate alone is visible in the README or a job summary.

## Approach

Have the reports job break the total down by crate (or add a per-crate summary line), and link
the crate's figure from the README.

## Acceptance criteria

- [ ] The crate's line coverage is visible on its own.
