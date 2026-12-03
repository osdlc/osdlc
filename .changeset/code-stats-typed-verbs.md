---
"@osdlc/code-stats": minor
---

code-stats reads git and gh only through typed-git and typed-gh verbs (task T-01): blobs through `catFileBatchChunks`, a change's diff through `diffText` and `diffAddedFile`, and a PR's base and head through `prView`. **Breaking:** `Repo` no longer has `gitBytes`; pass a bytes runner as `runners.gitBytes` to `openRepo`, which hands it to the `Git` client. `DIFF_FLAGS` stays for diffs typed-git has no verb for. Reports are unchanged.
