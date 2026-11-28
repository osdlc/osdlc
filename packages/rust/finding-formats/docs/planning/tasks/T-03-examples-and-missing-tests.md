---
id: T-03
type: task
state: open
created: 2026-11-28
---

# T-03: Add examples and tests for the uncovered items

## Goal

Every public item has an example, and the four fact accessors are tested.

## Today

`examples/read.rs` is the only example. `tests/formats.rs` never reaches `Facts::is_empty`,
`Facts::iter`, `Fact::Bool` or `Fact::Text`.

## Approach

Add examples importing only `finding_formats::` for the items without one, and tests for the four.

## Acceptance criteria

- [ ] Each public item appears in an example; the four are tested.
