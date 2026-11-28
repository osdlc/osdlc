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

CI does not run `cargo llvm-cov` for this crate.

## Approach

Run it in CI and publish the figure.

## Acceptance criteria

- [ ] CI reports the crate's line coverage.
