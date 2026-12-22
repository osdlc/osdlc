---
'@osdlc/json-canvas-core': patch
---

Fixes, and corrections to the README and TSDoc.

- Operations refuse what `validateCanvasData` would reject, as the README said, so a valid canvas stays valid. `createNode` and `createEdge` accepted an empty id, a missing required property and, like `updateNode` and `updateEdge`, values such as a `subpath` without its `#` or an unknown side. These now fail with `VALIDATION_FAILED`, or `INVALID_NODE_TYPE` for a missing or unknown node type. An update that would change an id fails too, and a move, copy, align or distribute whose position overflows fails with `INVALID_POSITION`.
- `alignNodes`, `distributeNodes`, `moveNodes` and `duplicateNodes` fail the same way instead of writing `NaN` for a node whose coordinate is missing, on a canvas that was never validated.
- An operation that throws an error which is not its own refusal, such as a Node system error, no longer returns that error as an `OperationError`. It throws, as other bugs do.
- An operation that changes nothing returns the canvas it was given, frozen like any canvas an operation returns, so history records no step and keeps redo. `deleteNodes` and `deleteEdges` with no ids, and `updateNode` and `updateEdge` to the values already there, used to record one. A batch that undoes its own changes still counts as a change. `duplicateNodes` with no ids no longer reports an empty `created`.
- `SnapshotHistory.revertTo` refuses a checkpoint whose state was undone and then replaced by another edit. It used to return a different state. The message for a state that pruning dropped is now "Checkpoint state is not on the undo stack".
- `CanvasViewModel.findNodeAtPoint` follows `sortNodesForRendering`, so a group no longer hides a node drawn on top of it.
- A generated id is never empty and never one already on the canvas.
- `mergeConfig`, and the config of `CanvasViewModel`, use the default for a value that is `undefined`.
- `CanvasViewModel.setScale` ignores `NaN`, and `setPan` a value that is not finite. A `NaN` scale used to break every later zoom step.
- `resolveColor` returns names such as `constructor` as they are, not a member of `Object.prototype`.
