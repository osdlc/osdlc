---
"@osdlc/repo-cleaner": patch
---

`clean` keeps more work that it did not see before.

- A commit in a submodule that only a tag, another local ref, or HEAD of a worktree linked to the submodule holds counts as unpushed now, so the row is `review` with `abandon-unmerged`. Such a commit was deleted with the worktree, or with the record of one that is gone. A tag that was fetched counts too when no remote branch has its commit, since git does not record where a tag came from.
- A worktree is not removed when its HEAD, or HEAD of one of its submodules, moved after the worktree was judged, also when it is back where it was. A commit made in between can be in the reflog alone, which goes with the worktree. `evidence.headReflog`, a digest of the HEAD reflog, is new on a worktree and on each of its submodules, and a plan records them. For a plan made by an older version only the moves during the run are seen.
- With `clean --archive`, the files are compared with the archive as the last check before the remove, so a file saved during the other checks stops it.
- A broken submodule in the main checkout no longer fails the fetch, and with it the sweep of the whole repository. The fetch does not go into submodules now, whatever `fetch.recurseSubmodules` and `submodule.recurse` say.
