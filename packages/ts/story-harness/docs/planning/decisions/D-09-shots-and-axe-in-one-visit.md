---
id: D-09
type: decision
state: accepted
created: 2026-12-24
---

# D-09: Shots and axe in one visit

## Decision

- `--with-a11y` adds the accessibility check to the screenshot check or to
  `--update`. Each story and theme is opened once, shot, then scanned with
  axe-core. A narrow shot opens the story once more, after the scan.
- It amends [D-07](D-07-accessibility-and-walk-modes.md), which has one mode
  per run. `--a11y` and `--walk` stay modes of their own, and refuse the flag.
- The scan, its parameters and its report are those of `--a11y`, at the same
  path. Both specs call one function, in `a11y-scan.ts`.
- A story that errors, or whose shot does not match, is still scanned, so the
  report does not depend on the shots.

## Why

- Opening and settling a story is most of a test. A package that gates on both
  checks paid for it twice. On a made-up build of 120 stories, the check took
  95 s and `--a11y` 114 s, against 122 s for the check with `--with-a11y`.
- The scan comes after the shot, so axe-core's injected script cannot move a
  pixel.
- It is a flag and not the default, because a violation fails a check that
  passed without it.
- `--walk` stays apart: it moves focus, and it is a survey, not a gate.

## Consequences

- One exit code covers both checks. The output and the two results folders say
  which failed.
- `--update --with-a11y` with a violation writes the baselines, exits non-zero
  and prunes nothing, as any failed update does.
