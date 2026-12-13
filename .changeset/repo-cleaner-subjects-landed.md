---
"@osdlc/repo-cleaner": minor
---

Recognise rebased work whose patches changed, by commit subject. When no patch check passes, a local branch or a worktree is `delete` with `abandon-unmerged` if every commit has a commit with the same subject and author on the default branch and each line the branch adds or removes is the same there. A partial match, or a full match whose changes are not all there, stays `review` with a note. The result is in `evidence.subjectsLanded`. Merge commits and generic subjects (`wip`, `fixup!`, `squash!`, `Merge …`, fewer than three words) never match.
