---
id: T-01
type: task
state: done
created: 2026-11-28
---

# T-01: Declare stability tiers and make growable types non_exhaustive

## Goal

Every public item says whether it is stable, and error and option types can grow without a breaking
change.

## Today

No public item states a tier. `CommandError` (`src/cli.rs`), `FailureClass` and `Failure`
(`src/failure.rs`), `Exit` (`src/exit.rs`), `RunOptions` (`src/testing.rs`), `HelpDepth` and the
app-run type are not `#[non_exhaustive]`. The `help` and `schema` group is the part most likely to
change.

## Approach

Mark each item's tier in its docs, list the experimental ones (the `help` and `schema` group) in a
README `## Stability` section, and test that the list and markers agree. Add `#[non_exhaustive]` to
the error and option types, and decide for the wire types whether the format will grow. Decide
whether `settle` stays public.

## Acceptance criteria

- [x] Tiers declared and tested; error and option types are `#[non_exhaustive]`.

## Done

- The README's `## Stability` section lists the experimental items: the
  `help` and `schema` group, everything public from `src/builtins.rs`,
  `src/help.rs` and `src/schema.rs`. Every other item is stable.
- Each experimental item says `**Experimental.**` in its docs. A type that
  derives `JsonSchema` carries the marker in `#[cfg_attr(doc, doc = ...)]`, so
  schemars does not copy it into the published schemas.
- `tests/stability.rs`, adapted from `web-access`, checks that the README list
  and the markers name the same items, and that the marker is not in the
  `help` and `schema` payload schemas.
- `CommandError`, `FailureClass`, `Failure`, `RunOptions`, `HelpDepth` and
  `AppRun` are `#[non_exhaustive]`. New builders and a constructor keep them
  buildable outside the crate: `RunOptions::terminal`, `HelpDepth::depth`,
  `HelpDepth::full` and `AppRun::new`.
- `Exit` and the `--json` document types stay exhaustive, and `settle` stays
  public and stable. [D-02](../decisions/D-02-version-line-and-stability.md)
  says why.
