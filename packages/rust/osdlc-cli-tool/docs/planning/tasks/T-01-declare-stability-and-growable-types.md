---
id: T-01
type: task
state: open
created: 2026-11-28
---

# T-01: Declare stability tiers and make growable types non_exhaustive

## Goal

Every public item says whether it is stable, and error and option types can grow without a breaking
change.

## Today

No public item states a tier. `CommandError` (`src/cli.rs`), `FailureClass` and `Failure`
(`src/failure.rs`), `Exit` (`src/exit.rs`), `RunOptions` (`src/testing.rs`), `HelpDepth` and
`AppRun` (`src/testing.rs`) are not `#[non_exhaustive]`. The `help` and `schema` group is the part
most likely to change.

## Approach

Mark each item's tier in its docs, list the experimental ones (the `help` and `schema` group) in a
README `## Stability` section, and test that the list and markers agree. Add `#[non_exhaustive]` to
the error and option types, and decide for the wire types whether the format will grow. Decide
whether `settle` stays public.

## Acceptance criteria

- [ ] Tiers declared and tested; error and option types are `#[non_exhaustive]`.
