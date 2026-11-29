---
id: T-05
type: task
state: open
created: 2026-11-28
---

# T-05: Report test coverage

## Goal

The crate's line coverage is measured in CI and visible.

## Today

Neither the README nor the CI workflows run `cargo llvm-cov` for this crate.

## Approach

Run `cargo llvm-cov -p command-seam` in CI and publish the figure in the README or a job summary.

## Acceptance criteria

- [ ] CI reports the crate's line coverage.
