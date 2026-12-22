---
"@osdlc/repo-cleaner": minor
---

Recognise rebased work whose patches changed, by commit subject. When no patch check passes, a local branch or a worktree is `delete` with `abandon-unmerged` if every commit has a commit with the same subject, author and author date on the default branch and every change the branch makes is there too: each line it adds or removes, each mode it sets, and the same symlink, submodule commit or binary file. The commits it matched must have made those line changes themselves. A partial match, or a full match whose changes are not all found there, stays `review` with a note. The result is in `evidence.subjectsLanded`; a remote branch records only the counts, and its verdict does not change. Merge commits and generic subjects (`wip`, `fixup!`, `squash!`, `Merge …`, fewer than three words) never match.
