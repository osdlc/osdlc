---
"@osdlc/code-stats": patch
---

The file-system reader finds the git directory whose `info/exclude` and `info/attributes` apply with typed-git's `resolveGitDirs`, still without running git. A worktree whose record was pruned now reads its main repository's `info/exclude`, as the record's path names it.
