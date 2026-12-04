---
"@osdlc/pr-update": patch
---

A target's `git-ref` record and lease run git on the target's own runner, through ref-lease's new `runner` option, so a run started from a git hook clears the hook's `GIT_DIR` and related variables there as it does for the target's other git calls. They no longer set `GIT_DIR` and `GIT_COMMON_DIR` to the target's repository instead. The exported `refAttemptStore` and `refBranchLease` take `runner` too.
