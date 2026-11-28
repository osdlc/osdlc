---
id: T-02
type: task
state: open
created: 2026-11-28
---

# T-02: Move schemars to 1.x or record why not

## Goal

The public schema types do not pin callers to an old `schemars`.

## Today

The workspace pins `schemars = "0.8.22"` and the crate's output schemas are derived from it, so
callers deriving `JsonSchema` for their payloads must use 0.8. Moving later is a breaking change.

## Approach

Try 1.x. If it works, move before the next minor release; if not, say in the README which `schemars`
line the crate follows and why.

## Acceptance criteria

- [ ] The crate builds on one `schemars` line the README names.
