---
"@osdlc/repo-cleaner": patch
---

Fixed: `clean` could delete work that it had not been able to read. Such a worktree is `blocked` now.

- A folder in a worktree or its submodule that you may not read: `git status` leaves it out with only a warning, so the worktree was judged clean, and its remove deleted what it could. Tracked and untracked folders are tried at any depth, ignored ones at their top. The blocker is `worktree-unreadable`, or `submodule-unreadable` in a submodule.
- A worktree that is gone, whose git dir keeps a damaged submodule git dir: that was passed over, and the prune deleted it. A lost `HEAD`, a git dir that may not be read, and a lost branch or stash whose reflog is still there now give `submodule-unreadable`. A stash whose own reflog is lost counts as one stash. A HEAD that names no commit stands for the one it was last at.
- An untracked folder further down whose `.git` leads nowhere, and a repository in a folder whose name is not valid UTF-8: both give `nested-repository` now.
