---
"@osdlc/repo-cleaner": patch
---

Fixes, and corrections to the README, the help text and TSDoc.

- Rows are judged against the remote-tracking ref (`refs/remotes/origin/main`), whatever else is called `origin/main`. A local branch or tag of that name used to stand in for it, so a branch whose work was only there could read as fully merged and be deleted without a grant. The archive of `--archive` is built on the same ref.
- A branch with the same name as a tag keeps its name and is judged by its own tip. Its row used to be named `heads/<name>`, so it was not recognised as the default branch or as one checked out in another worktree, its pull request was not found, and its delete failed.
- A gone worktree whose branch was deleted is no longer taken as safe because a tag has the branch's name: pruning it needs `abandon-unmerged`.
- `--spare <name>` and a `--spare` glob match a remote branch by its name when the remote's own name holds a `/` (`team/mirror`). Such a branch used to be deleted.
- A repository on a branch with no commit yet (`git checkout --orphan`) is swept. It used to be reported as unreadable. Without a remote default branch, the default branch is a local branch `main` or `master`; a tag of that name no longer counts.
- A symbolic branch, such as `master` made an alias of `main` with `git symbolic-ref`, is kept, locally and on a remote that reports it, and so is the branch it points to. Deleting the alias used to delete that branch, the default branch included, without a grant. Where the remote does not report it (git protocol v0) and the branch its HEAD names goes that way, the step fails and says how to restore it, as long as the remote can still be listed.
- `--archive` no longer lets `discard-archived` stand for the risks of a worktree whose HEAD names no commit: a branch with no commit yet, or one deleted under the worktree. Its files used to be deleted with nothing archived. Such a row needs `abandon-unmerged` and `discard-changes`.
- `--archive` refuses a worktree with a staged change that was undone in the file also when other files changed, whose file was deleted after it was staged, or whose path an ignore rule matches. The staged change used to be lost with `discard-archived` alone.
- `--archive` works in a repository whose folder name starts with a dot, such as `.dotfiles`. The push used to be refused.
- A remote URL target can be swept again when your git config rewrites the URL with `url.<base>.insteadOf` or `pushInsteadOf`. The kept clone used to be refused as a mirror of another URL. A rewrite in the clone's own config is still refused, and so is an `include` or `extensions.worktreeConfig` there. Setting `clone.defaultRemoteName` in your config no longer stops the second sweep either.
- A URL's password with an unescaped `@`, `?`, `#` or `/` is left out of targets, remote names and git's errors, where the URL does not read as one of another host or port. Part of it used to be shown. A query string is left out of remote names too.
- A repository inside an untracked directory blocks its worktree at any depth, not only at the top, and so does an ignored directory there that is itself a repository. It used to be deleted with the worktree, and `--archive` held at most a reference to it.
- The text and summary reports, error lines and the questions of `clean -i` strip terminal controls from names, paths, commands and git's output. `--format commands` and `--format json` are unchanged.
- A clean worktree with a patch match that `git merge-tree` does not confirm no longer says `abandon-unmerged` is required when its upstream has its commits. A file moved with `git add -N` is named by its new path in a row's notes.
