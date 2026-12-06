---
'@osdlc/observe': patch
---

The macOS process scan no longer reads a second `ps` that never exited (a
timeout, a failed spawn) as "every tagged process exited". command-seam
reports such a run with a stand-in exit code 1 and no output, which the scan
took for `ps -p`'s answer when none of the pids is left, so it returned an
empty list and reconcile could end live sessions. It now returns `null`,
"could not tell".
