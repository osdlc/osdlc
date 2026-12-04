---
"@osdlc/workstation-cleaner": patch
---

A row ticked on the web page and left out by the dry run is named in the clean's result and receipt, under Skipped or left out with its reason, instead of being missing. The docker plugin's `delete` reports what it came to: removed, already gone, or the bytes `docker builder prune` freed.

Headlines count rows already gone and rows that freed nothing apart from rows deleted ("Done: 1 deleted, 4 KB freed · 2 already gone"), and a run whose re-check left rows out is partly done. History reads each receipt's plan, so its line says the sizes the receipt view does, and its Deleted column counts as the headline does. Result cards group rows on the explanation as written, so two places that shorten alike stay apart, and rows of one card whose short names collide are named with enough of their path. Removing only git's record of a worktree reports freed nothing. Orca reports a record as already gone only when, asked again, it no longer lists it. The git plugin explains a prune refused as `prune-unreadable` and gives the dry-run command to check. A receipt's `status` can be `complete` with `outcome: partly-done` when only the re-check left rows out; the README says so.
