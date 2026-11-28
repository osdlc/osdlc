---
id: T-03
type: task
state: open
created: 2026-11-28
---

# T-03: README: when not to use, and supported platforms

## Goal

A reader can tell whether the crate fits and where it runs.

## Today

`README.md` says what the crate is but not when not to use it (no per-scope grants or standing
policy: use the npm package; a grant is keyed on the root, not a content hash), and it does not
state the platforms. CI tests on Linux, macOS and Windows; file modes apply on unix only, and
Windows path-case folding is not ported (the npm twin folds).

## Approach

Add a when-not-to-use paragraph and a Platforms section that says what differs off unix.

## Acceptance criteria

- [ ] Both are in the README.
