---
"@osdlc/ref-lease": patch
---

`fetchRef` and `fetchNamespace` retry when another process deletes a local ref during the fetch, as a pruning fetch does. They also read how git 2.51 and later word a lost race for a local ref (`fetching ref <ref> failed: …`), a held lock file included. Before, each of these was a `GitFailed` on the first attempt.
