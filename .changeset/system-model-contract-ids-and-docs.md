---
"@osdlc/system-model-contract": patch
---

Fixed: the package and code examples in `IDS` write an npm scope with a plain `@`, not `%40`, as the system pack says and `@osdlc/system-model-views` expects, and so do the README's examples. An id with `%40` names a different node. The code example names the file that defines its symbol, and the authored one is an id the pack accepts, `cap:C-0002`. `STANDARDS` gives the FinOps FOCUS licence as CC BY 4.0. The docs now say that a level's file is keyed by the level's id, that a static build needs kind and view names that percent-encoding leaves alone, that a relation's `from` or `to` is `['*']` for any kind, that a node's parent can be of any kind the registry allows, and which registry lists do not come from the system pack.
