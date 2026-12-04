---
"@osdlc/pr-update": patch
---

The check that a run folder's run is still alive now calls file-lock's `sameProcess` with the new `toleranceMs` option set to the 10-minute margin, instead of repeating its rule. The rule is unchanged for every folder name `update` writes.
