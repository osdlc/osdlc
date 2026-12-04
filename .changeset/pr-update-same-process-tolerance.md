---
"@osdlc/pr-update": patch
---

The check that a run folder's run is still alive now calls file-lock's `sameProcess` with the new `toleranceMs` option set to the 10-minute margin, instead of repeating its rule. The rule is unchanged for every folder name `update` writes. A hand-made name is now read as `sameProcess` reads a number: `<pid>.0` counts as alive while the pid is, and a time below 10^11 is read as seconds.
