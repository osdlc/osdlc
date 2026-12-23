---
id: T-01
type: task
state: done
created: 2026-11-22
---

# T-01: Checkpoints name a state

## Goal

A checkpoint stays valid only while the state it marked is still on the history, and `revertTo` fails when it is not.

## Today

Done. Each recorded state gets a number that is never used again, and `checkpoint()` returns the
number of the current one (see [D-06](../decisions/D-06-checkpoints-are-opaque-handles.md)). Before,
a checkpoint was a count of recorded steps. After an undo followed by a new edit the count could name
a different state, and `revertTo` succeeded and returned that state.

## Approach

- [x] Record the state a checkpoint marks, or a token that identifies it, when `checkpoint()` runs.
- [x] Make `revertTo` fail with `INVALID_OPERATION` when that state is no longer on the undo stack.
- [x] Keep the handle opaque, so the representation can change without a release note.

## Acceptance criteria

- [x] A test takes a checkpoint, undoes, edits, and gets an error from `revertTo`.
- [x] The existing pruning and `clear` tests still pass.
