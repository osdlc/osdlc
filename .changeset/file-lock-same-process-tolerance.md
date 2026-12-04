---
"@osdlc/file-lock": minor
---

`sameProcess` takes `toleranceMs`: how long after a recorded instant the process may have started and still match. The default stays 2000. Widen it for an instant read from a wall clock that may have been stepped. It does not widen the match of zoneless `ps` text, whose time-zone offsets are 15 minutes apart, so a wide tolerance would match any text, and it does not change the check of a Linux `processIdentity`, which counts ticks since boot. `holderGone` takes `toleranceMs` too and passes it to `sameProcess`.
