---
"@osdlc/pr-update": patch
---

`update` no longer runs git in a kept worktree's owner only because that owner holds pr-update's clone marker (`pr-update-clone.json`). Such an owner is now checked as `mirror prune` and `kept push` check a clone before the kept tree is discarded through it, whether the PR moved, `--retry-failed` named it, or `--discard-kept` asked. When the check fails (the marker is a symbolic link, or cannot be read, say), the kept tree and its owner are left alone: the PR is skipped with reason `kept worktree <path> stays: <why>`, and under `--discard-kept` the record is listed in `keptRefused` with the same reason. A kept tree whose owner passes the check is discarded under the clone's lock, as before.
