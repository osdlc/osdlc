---
"@osdlc/workstation-cleaner": patch
---

A git branch or worktree whose commits look merged into the default branch, squashed or one by one, but whose content `git merge-tree` did not confirm, now explains itself as that (`held:squashed-unconfirmed` or `held:rebased-unconfirmed`) rather than as holding work no remote has. Its `heldBecause` gives a `git diff` to check it against the default branch, then the usual `--pick … --allow abandon-unmerged`. What is held, protested or deleted does not change.
