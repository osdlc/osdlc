---
id: T-02
type: task
state: done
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

- [x] The crate builds on one `schemars` line the README names.

## Done

- The workspace takes `schemars = "1.0"`. The lockfile has 1.2.3, and the
  tests also pass on 1.0.0, the version the minimal-versions job picks.
- `payload_schema` uses schemars' draft 2020-12 settings. schemars 1 writes
  `$defs` and `prefixItems` itself, so the crate's own rewrite from draft
  2019-09 is gone.
- The schema tests pass unchanged: an `Option` still takes `null`, a tuple
  still has `prefixItems` and no `items`, and `$defs` from two payloads still
  merge or clash as before.
- The README names the line: a payload derives `JsonSchema` from schemars 1.x.
