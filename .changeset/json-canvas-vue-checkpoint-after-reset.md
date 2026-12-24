---
"@osdlc/json-canvas-vue": patch
---

Fixed: `revertTo` of `useCanvasOperations` refuses a checkpoint taken before `reset()`. It could match the checkpoint to a state of the new canvas and undo the edits made since that state.
