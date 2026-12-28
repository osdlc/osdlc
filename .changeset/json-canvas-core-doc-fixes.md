---
"@osdlc/json-canvas-core": patch
---

Docs: the TSDoc of `isOperationError` says that it checks the shape only, and that an operation returns its error and does not throw it. The TSDoc of `UpdateNodeOperation` says that the update fails when the node is left without the `text`, `file` or `url` its type requires.
