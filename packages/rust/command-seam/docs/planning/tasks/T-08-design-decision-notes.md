---
id: T-08
type: task
state: open
created: 2026-11-28
---

# T-08: Record design decisions as notes

## Goal

The reasons behind the crate's shape are written down.

## Today

`packages/rust/command-seam` has no `docs/planning/decisions/`. The decisions are only implied by
the code: synchronous scope, no shell, failures as values, the stricter checked form, reading pipes
on the calling thread, no `SIGCHLD` handler, and the signal-forwarding rule.

## Approach

Write one short note per decision, in the shape of the notes under
`packages/rust/web-access/docs/planning/decisions/`.

## Acceptance criteria

- [ ] One note per decision above.
