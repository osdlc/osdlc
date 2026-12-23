---
id: D-06
type: decision
state: accepted
created: 2026-11-22
---

# D-06: Checkpoints are opaque handles

## Decision

`SnapshotHistory.checkpoint()` returns a number that callers treat as a token. They pass it to
`revertTo` and do nothing else with it. It is not an index into `getEntries()`.

Each recorded state gets the next number in a count that only grows, and the handle is the number of
the current state. No two states of one history share a number, so the handle keeps naming the same
state when the oldest steps leave the stack. `revertTo` refuses a handle whose state is not the
current one and not on the undo stack.

## Why

- An index into the undo stack goes stale when pruning shifts the stack, and then points at an
  unrelated state with no error.
- A number that is never given out twice survives pruning and a dropped redo branch, and a state that
  is gone is detectable.

## Consequences

- The type is `number`, so the token is not enforced. The README says not to do arithmetic on it.
- The handle used to be a count of the steps before the state. After an undo and a new edit it could
  name another state. [T-01](../tasks/T-01-checkpoints-name-a-state.md) fixed that.
