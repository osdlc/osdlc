---
"@osdlc/json-canvas-core": patch
---

`updateEdge` no longer reads every node on each call, so a batch of edge updates on a large canvas is fast again. 0.4.1 had made it slow. What the operation accepts and refuses is the same.

`matchNodeSize` fails with `INVALID_DIMENSIONS` when the width or height it would copy is not a positive finite number, on a canvas that was never validated. Before, it wrote the bad size to every other node in the list. A bad size on the dimension that is not matched does not stop it.
