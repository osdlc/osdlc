---
"@osdlc/typed-git": patch
---

Answers that a git setting, a detached HEAD or a refused commit used to change:

- `branches()` no longer lists a detached HEAD, `(HEAD detached at …)`, as a branch, and gives one name per entry under `column.ui=always`. It runs `branch --list --no-column --format=%(refname)`.
- `logSubject`, `log`, `logLines`, `logOneline` and `reflog` pass `--no-show-signature`. Under `log.showSignature=true` gpg's words came before a signed commit's subject, line or sha.
- `hasStagedChanges` passes `--no-relative`. Under `diff.relative=true`, from a folder below the root, it answered `false` when what was staged is outside that folder, and `revertOnly`, which checks with it, then committed that too.
- `merge`, `rebase` and `rebaseContinue` read exit 1 as a conflict only when git's conflict report is on stdout. A clean merge whose commit a hook refused, or a `rebase --continue` stopped by an unstaged change, an untracked file or (with `rebase.backend=apply`) an emptied commit, read as a conflict with no paths; each now throws. They run with `GIT_MERGE_VERBOSITY=2`, git's default, so `merge.verbosity=0` cannot hide the report.
- `rebase` no longer reports `alreadyUpToDate` for a commit whose subject says "is up to date", under `rebase.backend=apply`.
- `topLevel`, `gitDir`, `gitCommonDir` and `mainCheckout` keep a space that ends a folder's name.
- A local file git may not read (`unable to access '<path>': Permission denied`) is an `exit` failure, no longer `remote-unreachable`.
- `readRemote` asks for an SSH alias as the URL writes it. It asked for the lower-cased name, and ssh matches `Host` patterns by letter case, so `git@GitHub-Work:…` did not resolve.
- `catFileBatch` reads `<sha> submodule`, git 2.51's answer for a submodule whose commit is not in the repository, as `missing`, as older git answers it. It threw.

A fake runner that matches the argv of `branches`, `hasStagedChanges` or the `log` verbs needs the new flags. A fake that answers `branches` must print full ref names.

The notes on `worktreePrune`'s default expiry, `lsTree` paths from a subfolder, `currentBranch` before the first commit, and an abbreviated sha given to `cachedCheckout` are corrected.
