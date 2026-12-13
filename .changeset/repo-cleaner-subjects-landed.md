---
"@osdlc/repo-cleaner": minor
---

Recognise rebased work whose patches changed, by commit subject. When no patch check passes, a local branch or a worktree whose every commit has a commit with the same subject and author on the default branch is `delete` with `abandon-unmerged`; a partial match stays `review` and names the commits that did not match. The counts are in `evidence.subjectsLanded`. Merge commits and generic subjects (`wip`, `fixup!`, `squash!`, `Merge …`, fewer than three words) never match.
