---
id: T-01
type: task
state: open
created: 2026-11-28
---

# T-01: Declare stability tiers and make growable types non_exhaustive

## Goal

Every public item says whether it is stable, and `Error`, `Format` and `Fact` can grow.

## Today

`Error`, `Format` and `Fact` in `src/error.rs` and `src/model.rs` are not `#[non_exhaustive]`. No
item states a tier. `Report::unmatched` has unspecified behaviour, and its docs do not say so.

## Approach

Add `#[non_exhaustive]` to the three, keep `Finding`, `Report`, `Options` and the lcov structs
exhaustive for 0.x, document `Fact::Bool` and `Fact::Text`, mark every item stable except
`Report::unmatched`, list it in the README and test the list.

## Acceptance criteria

- [ ] Tiers are declared and tested; the three types are `#[non_exhaustive]`.
