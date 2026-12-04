---
'@osdlc/workstation-cleaner': minor
---

Clean results say what happened. A receipt records an `outcome` beside its `status` (`done`, `partly-done`, `nothing-deleted`, `stopped`); older receipts are read from their steps. The web result card, History, the CLI clean summary and the `report` page share one summary: a headline such as "Partly done: 14 deleted, 16 GB freed · 10 refused · 1 skipped", and rows grouped into Deleted, Refused, Failed, Skipped and Notes, with rows of the same cause on one card, short names with the full path in a fold, and sizes in a person's units.

A plugin's `delete()` may return `{ text, outcome?, freed? }`, with `outcome` one of `removed`, `already-gone` or `freed-nothing`; a `deleted()` hook may return `{ outcome: 'not-tracked' }`. The built-in plugins and descriptors report them, `kit.removeFolder` returns one, and orca reports a record it no longer has as already gone or not tracked. The git plugin gives each of repo-cleaner's refusal codes its own explanation and fix; a prune that would drop other broken worktrees names them all and the `git -C <repo> worktree prune` that finishes the job.
