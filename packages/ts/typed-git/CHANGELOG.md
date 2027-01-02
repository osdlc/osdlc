# @osdlc/typed-git

## [Unreleased]

## [0.25.4] - 2027-01-02

### Fixed

- 21d1aef: `discoverCheckouts` and `scanForCheckouts` find a checkout whose folder name starts with a dot, such as a clone of an owner's `.github` repository. Dot-named folders that are not checkouts are still not entered. A scan of a home folder now also finds clones such as `~/.oh-my-zsh`. The locator in `@osdlc/ecosystem`, a directory target of `@osdlc/repo-cleaner` and the checkout search of `@osdlc/workstation-cleaner` find them too.

## [0.25.3] - 2026-12-25

### Changed

- 8270ec0: Answers that a git setting, a detached HEAD or a refused commit used to change:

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
- Updated dependencies:
  - @osdlc/command-seam@0.16.3

## [0.25.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.2

### Fixed

- 607e4d1: `parseRemoteUrl`, `parseRemoteRepo`, `readRemote` and `remoteOwnerRepo` read the host of a `scheme://` remote from after the last `@` before the path. When a user or password held an unescaped `@`, the text after the first one was read as part of the host, so a tool that shows the host could show a piece of the password. If you kept or shared such output, replace that password.

## [0.25.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/result@0.1.1

### Fixed

- 9e3d8bf: the README and TSDoc now say which exit code git gives a malformed config key, which verbs run with `LC_ALL=C`, when `diffNoIndex` and `diffAddedFile` throw, that `conflicts` does not depend on the locale, and which code each client writes itself.
- bef2747: two bugs, listed below, with corrections to the README and TSDoc.

  - `./testing`: `makeGitFixture`, `makeOriginAndCheckout` and `makeBareAndWorker` run their `git init` and `git clone` under the fixture's `identity` too. An `identity` that sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM`, as the README says to, now also keeps out `init.templateDir`, whose hooks used to be copied into the fixture, and `clone.defaultRemoteName`.
  - `AsyncGit.fileBytesAt` names the argv that ran in its failure, with the backend's `--git-dir`, `--work-tree` and `-c` settings, as `Git.fileBytesAt` does.

## 0.25.0

### Minor Changes

- 0e9386e: Client-wide settings, a one-call status report, and pinned rename detection.
  
  - `Git` and `cliBackend` take `config`, a list of `[key, value]` pairs passed as `-c <key>=<value>` before every command, and `timeoutMs`, the default time limit for every call. Each call takes `config` too, after the client's. A bad key (empty, no `.`, a leading `-`, or holding `=` or a newline) throws a `TypeError` before git runs.
  - `env` on the client, the backend and each call now takes `undefined` values, which remove the variable from git's environment (`{ GIT_DIR: undefined }`). The type is `GitEnv`.
  - `cliBackend` and every `AsyncGit` call take `processGroup` and `killTree`, command-seam's options of the same names, so a timeout or an abort also kills what git started.
  - `statusReport({ paths, untrackedFiles, ignored, noRenames, ignoreSubmodules })` reads `git status --porcelain=v2 --branch -z` into `{ branch, head, upstream, ahead, behind, entries }`, where each entry says whether its path is staged, unstaged, untracked or unmerged, with a rename's source and a submodule's state. `head` is `null` on an unborn branch. `parseStatusV2` is exported for callers that run the command themselves.
  - `repoState()` says whether a merge, rebase, `git am`, cherry-pick, revert or bisect is under way, and whether HEAD is detached. `gitPath(name)` and `gitPaths(names)` answer `rev-parse --path-format=absolute --git-path`.
  - `diffNameStatus` and `diffNameOnly` now always pass `--find-renames` (or `--no-renames`), so `diff.renames` in the user's config no longer changes their records. Both take `renameThreshold`; `diffNameOnly` takes `noRenames`; `diffNameStatus` takes `ignoreSubmodules` (`none`, `untracked`, `dirty` or `all`).
  - `worktreeAdd` takes `hooksPath`, which runs `git -c core.hooksPath=<dir> worktree add`, to choose which `post-checkout` hook runs, or none.
  - New exported types: `GitEnv`, `GitConfigEntry`, `IgnoreSubmodules`, `StatusReport`, `StatusReportEntry`, `StatusReportOptions`, `SubmoduleStatus`, `RepoState`.
- 0e9386e: New verbs on `Git` and `AsyncGit`, each with its options:
  
  - `hashObjectFile(path, { write, type, noFilters })` hashes a file from disk (`hash-object -- <path>`); `hashObject` takes `type` too. `objectFormat()` reads `sha1` or `sha256`, and `emptyTreeId(format)`, `EMPTY_TREE_SHA1` and `EMPTY_TREE_SHA256` give the empty tree's id with no git call.
  - `configAdd(key, value, { scope })` (`--add`), `configGetRegexp(pattern, { scope })` (`--get-regexp -z`, as `{ key, value }` rows, `[]` when nothing matches) and `configUnsetAll(key, { scope })` (`--unset-all`, `false` when the key was not set).
  - `worktreeLock(path, { reason })`.
  - `worktreePrune({ dryRun, expire })` now returns the records it removed, or would remove with `dryRun`, as `{ name, reason }` rows. It used to return nothing.
  - `revListCount({ rev, range, notRefs, notRefSets, paths })` and `reflog(ref, { maxCount })`, both ending their revisions with `--`.
  - `log` takes `patch` and `context`: each commit's diff, with the flags `diffText` pins (`--src-prefix=a/`, `--dst-prefix=b/` and the rest) and no `GIT_DIFF_OPTS`.
  - `checkoutIndex(paths, { all, prefix, force })`, `rmCached(paths, { recursive, ignoreUnmatch, quiet })`.
  - `pull(remote, refspec, { ffOnly, noFf, rebase, autostash, quiet })`, always with `--no-edit`.
  - `clone` takes `noCheckout`.
  - `maintenanceRun({ tasks, auto, quiet })` and `submoduleSync({ recursive, quiet, paths })`.
  - `mergeBaseIndependent(revs)` and `mergeBaseOctopus(revs)` (`null` when the revs share no ancestor).
  - `remotesWithUrls()` reads `git remote -v` into `{ name, fetchUrls, pushUrls }` per remote.
  - `diffNameOnly` takes `noRenames`.
  - New exported types: `CheckoutIndexOptions`, `ConfigEntry`, `HashObjectFileOptions`, `MaintenanceRunOptions`, `ObjectFormat`, `ObjectType`, `PrunedWorktree`, `PullOptions`, `ReflogEntry`, `ReflogOptions`, `RemoteUrls`, `RmCachedOptions`, `SubmoduleSyncOptions`, `WorktreeLockOptions`, `WorktreePruneOptions`.
- 0e9386e: **Breaking:** `remote()` is removed from `Git` and `AsyncGit`, and from `git.soft`. It was a deprecated alias that returned every remote name. Use `remotes()`, which returns the same list. The backend request kind `remote` is renamed `remotes`, and so is its `GitResults` key; a `partialBackend` handler keyed `remote` must be keyed `remotes`.
- 0e9386e: `resolveGitDirs(dir, { fs, invalid })` finds a checkout's git directory and common directory by reading files, with no git process: `<dir>/.git` as a folder, or the path a `.git` file names resolved against the file's folder (the file must start with `gitdir: `, as git requires; only the line endings at its end are dropped), then the git directory's `commondir` and `gitdir` files. The answer says whether the checkout is a linked worktree, whether the record's back-pointer names this `.git`, and where the main checkout is; it is `null` when `dir` has no `.git`. A pruned record still gets its common directory, inferred from its path. `fs` takes the four reads it makes, for a caller with its own file access; `nodeGitDirsFs` is the default: only a missing path (`ENOENT`, `ENOTDIR`) reads as absent, and any other error, such as a symbolic-link loop (`ELOOP`) or `EACCES`, throws from every read, `realpath` included, so a record whose back-pointer cannot be resolved is not taken for one that names another tree. The Rust crate's `GitDirsFs::realpath` returns `io::Result<Option<PathBuf>>` to the same end. Exported with the types `GitDirs`, `GitDirsFs` and `ResolveGitDirsOptions`, from the package entry and from `./client`.
- 0e9386e: A revision that is also a path name now works. Every verb that hands a revision to a git command that also takes paths ends the revisions with `--`, so a branch `next` beside a folder `next/` no longer fails with `ambiguous argument 'next': both revision and filename`. This covers `log`, `logLines`, `logSubject`, `diffNameOnly` and `diffStat` (after `rangeArgs`), `diffTree`, `diffTreeNumstat`, `aheadBehind` and `resetHard`, joining `diffNameStatus` and `diffText`, which already did. A token in `rangeArgs`, `rev` or `range` that names a path but no revision now throws (git's `bad revision`) instead of being read as a path; pass paths in `paths`.
  
  `grep` takes `rev`: search the tree at that revision instead of the working tree (`git grep -e <pattern> <rev> -- [paths]`). Each hit is prefixed `<rev>:`, as git prints it.
- 0e9386e: What the Rust `typed-git` crate does, the TypeScript clients now do too.
  
  - New verbs on `Git` and `AsyncGit`: `revert(rev, { noCommit, mainline })`, `revertAbort()`, `revertQuit()`, `restore(paths, { source, staged, worktree })`, `commitPaths(rev)` (every path a commit changed, built on `diff-tree -z` so a name that starts or ends with a space is kept whole), `shortSha(rev, { length })`, `logOneline(opts)` and `fileBytesAt(rev, path)` (a file's stored bytes at a revision, or `null`).
  - `commit` takes `author` (`--author=<author>`). `lsFiles` takes `withTree` (`--with-tree=<rev>`).
  - Composed operations on both clients: `revertOnly(rev, message, { author })` reverts one commit and commits it, refusing when anything is staged; `upstreamOfHead()` and `pushUpstream()` push HEAD to its upstream with `GIT_TERMINAL_PROMPT=0`; `cloneAtRef`, `refreshToRef` and `cachedCheckout` keep a cache clone at a branch, tag or sha; `worktreeCreate(base, branch, id)`, `worktreeIsHealthy(path)` and `worktreeDiscard(path)` manage worktrees under a base folder.
  - `gitInstall()` gives the path and version of the `git` the default runner spawns, or `null` when there is none.
  - New exported types: `CachedCheckout`, `GitInstall`, `GitInstallOptions`, `LogOnelineOptions`, `RestoreOptions`, `RevertOptions`, `ShortShaOptions`, `Upstream`.
- 0e9386e: The TypeScript clients and the Rust `typed-git` crate now behave the same.
  
  - `commitOnly(paths, message, { author })` is new on `Git` and `AsyncGit`: it commits only `paths`, read literally (`GIT_LITERAL_PATHSPECS=1`), and returns the new sha. A HEAD that names no commit afterwards throws the classified git failure.
  - `showAtRev` and `showAtRevChecked` run `show <rev>:<path> --`, so a work-tree path spelled like the object name (a folder `HEAD:docs`) no longer reads as absent. git then reports a missing path as `bad revision`.
  - `checkout` ends the ref with `--`. A name that is no ref but matches a file now throws, where git restored that file from the index and exited 0. `cloneAtRef` and `refreshToRef` check out the same way.
  - `mergeBase` runs under `LC_ALL=C` and throws on exit 1 with an `error:` or `fatal:` line, rather than answering `null`.
  - Output a verb cannot read throws the git failure: a `diffTreeNumstat` count that is neither digits nor `-` (it was `NaN`), a `checkIgnoreVerbose` line that is not a number, `gitPaths` output with more or fewer paths than names, and a `statusReport` record with too few fields, an unknown `XY` code or a rename without its score or source (it was skipped). `parseStatusV2` now returns `null` for such output.
  - `cloneAtRef` throws a `TypeError` for a ref that starts with `-` before anything is cloned. `cachedCheckout` throws the classified git failure, not a plain `Error`, for a checkout with no HEAD commit.
  - `worktreeIsHealthy` answers `false` for a worktree whose HEAD cannot be read, rather than throwing.
  - On a client bound to a repository (`gitDir`/`workTree`, or `cliBackend({ gitDir, workTree })`), `worktreeIsHealthy`, `cloneAtRef` and `cachedCheckout` act on the folder they are given without that binding, and with every one of `REPOSITORY_VARS` unset, so a `GIT_DIR` in the client's `env` does not bind them either; they used to ask about, clone over or check out in the bound repository. `GitBackend` gains an optional `withoutRepository()`, which `cliBackend` implements. The Rust crate's helpers do the same.
  - `worktreePrune` reads git's `Removing worktrees/<name>: <reason>` lines from stdout as well as stderr, stdout first: git 2.34 prints them on stdout, 2.35 and later on stderr. It used to read stderr only, so on git 2.34 it answered `[]`.
  - `worktreePrune` takes `strict: true`: any non-blank line on either stream that is not git's `Removing worktrees/<name>: <reason>` throws the classified failure instead of being skipped, with the first such line in the failure's new `unreadable` field (`GitFailure::unreadable()` in Rust). The argv is unchanged. The Rust crate has the same option as `WorktreePruneOptions::strict(true)`.
  - `RevSelection` takes `refSets`, starting points after `rev` and `range` and before the one `--not`, so `revListCount({ rev: 'HEAD', refSets: { branches: true }, notRefSets: { remotes: true } })` is `rev-list --count HEAD --branches --not --remotes --`. `log` takes it too. `revListCount` now needs `rev`, `range` or a `refSets` selector, and reads its count as digits only: output such as `1e3` used to be read as a number and now throws. The Rust crate matches with `RevSelection::ref_sets` / `LogOptions::ref_sets`.
  - `diffNoIndex(a, b, { context, binary, findRenames, stat, numstat })` is new on `Git` and `AsyncGit`. It runs `git diff --no-index -- <a> <b>` between two files or directories, with the same pinned flags as `diffText`, and works with no repository at all. It returns `''` when the two are the same and the diff text when they differ (git's exit 1). A path git cannot read throws. The Rust crate has `Git::diff_no_index(a, b, &DiffNoIndexOptions)`.
  - `logOneline` no longer takes `patch`, `context` or `relative`, whose diff text landed among its `<sha> <subject>` lines, and a caller without the types that sets one, or `format`, `nameStatus` or `numstat`, gets a `TypeError`. The Rust `log_oneline` refuses the same options.
  - `remotesWithUrls` lists a remote with no `url`, with an empty `fetchUrls`, and an empty `pushUrls` unless it has a `pushurl`; one with neither used to be left out. Its docs now say that `fetchUrls` holds the first `url` only, as `git remote -v` prints. The Rust `remotes_with_urls` matches.
  - `gitInstall({ timeoutMs })` honours a limit longer than 15 s: its `git --version` is its own run, no longer the clients' shared probe, which stays capped at 15 s. The Rust `git_install` with `GitInstallOptions::timeout` matches.
  - `reflog` and `log` throw a `TypeError` for a `maxCount` that is not a non-negative integer, and `forEachRef` for a `count` that is not a positive integer, before git runs: `-1` used to return everything and `NaN` reached git, and git reads `--count=0` as no limit. The Rust crate's `max_count` and `count` take a `usize`, which holds no negative value, and `for_each_ref` refuses a `count` of 0.
  - `revertOnly` refuses with an `exit` failure, changing nothing, when anything at all is staged, an intent-to-add entry or a submodule commit included, and while a merge, cherry-pick, revert, rebase or `git am` is under way or a multi-commit sequence has stopped. It then reverts and commits the whole index, so a path the revert follows through a later rename is committed too, and works from a subdirectory. A revert git refuses (exit 128, such as unstaged changes to a file it would touch) is left alone. After a conflict or a failed commit it rolls back with `reset --merge HEAD` and `revert --quit`, which also clears modify/delete conflicts, renamed paths and re-created files and keeps unstaged changes to other files. When that reset fails, as it does over a pre-commit hook's edit to a reverted file, `revert --quit` is not run and the reset's own failure is thrown, with its real exit code and a message that names the step that failed and the reset: restore the files it names (`git restore <path>`), then run `git revert --abort`. It commits with `--allow-empty`, as the staged check has already found a change, so git 2.34 under `diff.ignoreSubmodules=all` commits a revert of a submodule commit alone. A commit whose revert changes nothing (one already undone) answers `null`. The Rust `revert_only` matches.
  - `resetMerge(rev)` (`reset --merge <rev> --`) is new on `Git` and `AsyncGit`, and `reset_merge` on the Rust client.
  - `hasStagedChanges({ allSubmodules, intentToAdd })` can count a staged submodule commit that `submodule.<name>.ignore=all` hides (`--ignore-submodules=none`) and an intent-to-add entry (`--ita-visible-in-index`). The Rust `has_staged_changes` takes `&HasStagedChangesOptions`. `commitPaths` lists a submodule commit whatever its `ignore` setting.
  - `GitBackend.argvFor(argv, opts)` (optional, experimental) answers the argv the backend would run, its binding and `-c` settings in front; `AsyncGit` names it in a failure it raises itself, as `Git` does. `cliBackend` implements it.

### Patch Changes

- 0e9386e: `forceWithLeaseArg` (and so `push` with a lease) throws a `TypeError` for an empty `ref` or `expect`, as every other argument check does; it threw a plain `Error`. The `other` push rejection's hint no longer names the field by its TypeScript spelling: "Read the ref's raw reason and detail, and the remote lines on stderr."
  
  The package's tests now run the typed-git conformance suite, `packages/conformance/typed-git/`, which the Rust crate runs too. `pnpm --filter @osdlc/typed-git conformance:write` writes its expected values.

## 0.24.0

### Minor Changes

- fba8690: `log` and `logLines` take `notRefSets`, which excludes whole sets of refs with git's selectors after the same `--not` as `notRefs`: `{ remotes: true }` is `git log <rev> --not --remotes`, the commits no remote-tracking ref has. `remotes`, `branches` and `tags` take `true` or a pattern (`--remotes=origin`), and `glob` takes a list of `--glob=` patterns. An empty pattern throws a `TypeError`. The `RefSets` type is exported.

## 0.23.0

### Minor Changes

- e4fd2d8: New `gitConfigEnv(entries, parent?)`: the variables that set git config for
  every git a call reaches, to pass as a call's `env`. It sets each entry after
  whatever the environment already holds, as the next `GIT_CONFIG_KEY_<n>` pair
  and at the end of `GIT_CONFIG_PARAMETERS`. Setting it through
  `GIT_CONFIG_COUNT` alone is not enough: git reads `GIT_CONFIG_PARAMETERS`
  after it, so a `-c` a parent git passed on would still win.
  
  New `hooksOffEnv(parent?)`: `gitConfigEnv` with `core.hooksPath=/dev/null`,
  so a program started from a git alias or hook run as
  `git -c core.hooksPath=.husky` runs no hooks.
  
  `checkout` takes `noTrack`, which adds `--no-track` after `-b`/`-B <branch>`:
  the new branch gets no `branch.<name>.remote` or `.merge`.
- 7d512a5: `readRemote` reads a git remote into `{ host, owner, repo }` and resolves an SSH config alias first: `git@github-work:acme/widgets.git` reads as the host `ssh -G` gives for `github-work`. `sshAliasResolver(runner?)` builds the resolver it uses; it runs `ssh -G -- <alias>` from the home directory with a 5 s limit, caches each answer, and takes a runner so tests need no ssh. It passes ssh only a plain host name, labels of letters, digits, `_` and `-` joined by `.`; any other alias, one holding `$(…)`, `;`, `%` or a space say, keeps its own name with no ssh call, since an OpenSSH before 9.6 puts the host into a `Match exec` command unchecked. `isSshRemote` says whether a URL is an SSH remote. `sameRepo` says whether two `RepoCoordinate`s name one repository: owner and repo in any letter case, and the host when both carry one. All four are on the package entry, not on `@osdlc/typed-git/client`.
  
  `withoutRepositoryVars(runner?)` wraps a runner so the processes it starts do not inherit `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` or the other variables that pick a repository (`REPOSITORY_VARS`), as a program started from a git hook would. git then finds the repository from the directory it runs in. Both are on the package entry and on `./client`.
- 5561c33: A conflict from `merge`, `rebase` or `rebaseContinue` carries
  `rerereReplayed`, the paths git's rerere says it resolved from a recorded
  resolution, when there are any. Under `rerere.autoUpdate=false` this is the
  only positive word that a path was replayed: it stays unmerged in the index,
  and a binary or `-merge` conflict rerere never tracks is also absent from
  `git rerere remaining`.
  
  The list is git's words as printed, and git prints paths unquoted, so a file
  whose name holds a newline can put a line for another path on stderr. The doc
  says to check the conflicted paths from a `-z` listing first, and after
  `rebaseContinue` the paths that conflicted at the rebase's earlier stops too,
  and to ignore the list when any holds a newline or a carriage return.
  
  `lsFilesUnmerged` no longer drops a row whose path holds a newline or a
  carriage return.
  
  `checkAttr(attrs, paths)` reads `.gitattributes` as git does, through
  `git check-attr --stdin -z`: a `{ path, attr, value }` row per path and
  attribute, with paths on stdin so a name holding a newline is read as written.
  An attribute name that starts with `-` is refused before git runs.
- bfb3e24: `fetch` takes `refmap`, which passes `--refmap=<refspec>`. `fetchMany` does
  not: git ignores `--refmap` with `--multiple`.
  `refmap: ''` gives an empty map, so the fetch writes only the refspecs it is
  given. Without it, git also applies the remote's configured fetch lines to the
  refs it fetches, and a forced line into `refs/heads/` overwrites a local
  branch.
  
  **Breaking:** `prune: false` now passes `--no-prune`, which beats `fetch.prune`
  and `remote.<name>.prune` in the repository's config, where it used to pass no
  flag. A caller that passes `prune: opts.prune ?? false` stops pruning where the
  config said to prune. Leave `prune` out to let git config decide: that still
  passes neither flag.
  
  `parseRemoteRepo`, `parseRemoteUrl` and `readRemote` read an scp-style remote
  with no user, such as `github-work:acme/widgets.git` or
  `github.com:acme/widgets.git`, as git does; before they returned null, so
  `readRemote` never resolved such an alias. With no user, a single letter
  before the colon is a Windows drive (`C:/x`, `C:\x`), as git reads it on
  Windows, and these read it so on every platform: such a path is not a remote,
  and `isSshRemote` is now false for it.
- d232f10: **Breaking:** on Windows, `topLevel()`, `gitCommonDir()`, `gitDir()`,
  `mainCheckout()` and `worktrees()` paths now come back as `C:\x`, not git's
  `C:/x`. Compare them with `node:path` paths, or `path.normalize` both sides,
  instead of matching git's own output.
  
  On Windows, `topLevel()`, `gitCommonDir()`, `gitDir()`, `mainCheckout()` and
  each `worktrees()` path now come back in Node's form, `C:\x`, rather than the
  `C:/x` git prints, so they compare equal to the paths `node:path` makes.
  Elsewhere nothing changes. A Windows caller that compared these answers with
  git's own output, or stored them, now has `C:\x` where it had `C:/x`;
  `path.normalize` gives the same form for either.
  
  `mktree` refuses the names git's fsck reads as `.gitmodules` behind a
  backslash, such as `x\.gitmodules` and `x\gitmod~1`, when they are not a
  file. On Windows it also refuses `.gitmodules\x` that is not a file, and
  `.git` with an ignorable code point inside followed by `\x`, which Git for
  Windows reads as `.gitmodules` and `.git`.

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.22.1

### Patch Changes

- 3b7fc6b: `statusPorcelain()`, and so `isDirty()`, pass `--untracked-files=normal`, so a `status.showUntrackedFiles=no` in the user's config no longer hides untracked files. A check that found a worktree clean under that setting let `git worktree remove` delete files it never saw.

## 0.22.0

### Minor Changes

- ebdb5ad: `diffText` and `diffAddedFile` pass `--inter-hunk-context=0` and remove `GIT_DIFF_OPTS` from git's environment, so `diff.interHunkContext` and a `-u<n>` in `GIT_DIFF_OPTS` no longer change the lines of context: `diffText(rev, { context: 0 })` gives the changed lines alone. `GitVerb.env` values may be `undefined`, which removes the variable from the child's environment, as command-seam's `env` does. The docs now list every git setting that still changes the patch text (`diff.algorithm`, `diff.indentHeuristic`, `diff.renames` without `findRenames`, `diff.renameLimit`, `diff.ignoreSubmodules`, `core.quotePath`, `diff.orderFile`, `diff.suppressBlankEmpty`, `core.abbrev`, a funcname driver and binary attributes), say that `findRenames` also overrides `diff.renames=copies`, and say that `context` does not change `diffAddedFile`'s text. A bad `context`, `depth` or `jobs` of `NaN` or `Infinity` now names that value in the `TypeError`, not `null`.

## 0.21.0

### Minor Changes

- 3f84b08: `update` rebases with `--fork-point` when it does not know the parent's old head. A child of a PR rebased in an earlier run, without `--restack`, now leaves the parent's old commits behind when the clone's reflog still holds them, instead of replaying them onto their new versions. A fresh clone has no such reflog and rebases as before. `git.rebase(onto, { forkPoint: true })` in typed-git passes `--fork-point`.

## 0.20.0

### Minor Changes

- 1ba6088: `diffText` takes `context` (`--unified=<n>`, default 3) and `findRenames` (`-M`, off by default, so `diff.renames` still applies); `diffAddedFile` takes `context`. A negative or non-integer `context` throws a `TypeError`.

## 0.19.0

### Minor Changes

- c8470d6: `catFileBatch(names, { maxBytes, chunkBytes })` and `catFileBatchChunks` (on `Git` and `AsyncGit`) read many objects byte for byte through `git cat-file --batch`: one `--batch-check` for the sizes, then `--batch` for the blobs within `maxBytes`, in groups of about `chunkBytes`. Each name maps to `text`, `binary`, `too-large`, `not-blob` or `missing`.
- 0ce8abc: `fetchMany(remotes, { prune, quiet, noWriteFetchHead, noTags, jobs })`: `git fetch --multiple`, every remote in one call, up to `jobs` at once. Git fetches each remote it can and exits non-zero naming any that failed.
- 9c0f5ae: `forEachRef` takes `contains`, which passes `--contains=<commit>` so only refs whose history holds that commit are listed.

### Patch Changes

- Updated dependencies [6d37030]
  - @osdlc/command-seam@0.15.1

## 0.18.0

### Minor Changes

- b0ff1b3: `readTree(rev)` and `writeTree()` on `Git` and `AsyncGit` (and the verbs) run `git read-tree <rev>` and `git write-tree`. With `env: { GIT_INDEX_FILE }` on the call, they seed and read a temporary index, so a commit can be built from a working tree without touching the repository's own index.
- cb56f16: `submoduleUpdate()` on `Git` and `AsyncGit` (and the `submoduleUpdate` verb) runs `git submodule update --init --recursive --checkout` with the `file` and `ext` transports refused (a pull request's `.gitmodules` is not trusted): it checks out every submodule, nested ones included, at the commit the checked-out tree pins, and clones those not yet initialised.

## 0.17.0

### Minor Changes

- 6236a97: `diffText`, `diffAddedFile` and `diffNameStatus` pass fixed flags that pin their output against the git settings named below, and `diffText` and `diffNameStatus` never read a rev as a path.
  
  - `diffText` and `diffAddedFile` always pass `--no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short --unified=3`. Their text is a plain unified diff with `a/` and `b/` prefixes and three lines of context under `color.ui`, `color.diff`, `diff.external`, a `diff.<driver>.command` or textconv driver, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix`, `diff.dstPrefix`, `diff.relative`, `diff.submodule` and `diff.context`, so none of those settings stops `git apply` taking it. Other settings still apply: rename detection (`diff.renames`), `diff.ignoreSubmodules` and `diff.algorithm`, and the `GIT_DIFF_OPTS` environment variable, where `-u0` overrides the three lines of context. These are the two verbs whose output changes under a colour setting.
  - `diffNameStatus` always passes `--no-color --no-relative`. `--no-color` is a guard: git never coloured that output.
  - **Breaking:** under `diff.relative=true` with a cwd below the repository root, `diffNameStatus` and `diffText` now give paths relative to the root and list changes outside the cwd, where they gave paths relative to the cwd and left those changes out.
  - **Breaking:** `diffText` and `diffNameStatus` pass `--` after the rev or range, with or without paths. A rev that names a file but no revision now throws, where it returned that file's diff. A branch that shares its name with a file or folder now works, where git refused it as ambiguous.
  - `diffStat`, `diffCheck`, `log` and `logLines` with no `format`, and `grep` without `noColor` still follow the user's colour setting. `diffNameOnly`, `diffStat` and `diffCheck` still follow `diff.relative`. The README's new "Diff output and the user's git configuration" section lists them.
  - **Breaking for fake runners:** the argv of three verbs changed, so a `CommandRunner` keyed on the old argv no longer matches and gives its default reply. To migrate, key the fake on the new argv. `--` is passed once, when there is a rev, a range or a path.
    - `diffText`: `diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short --unified=3 [--cached] [--binary] [rev] [--] [paths]`. It was `diff [--cached] [--binary] [rev] [-- paths]`. The eight flags follow `diff`, and `--` follows a rev even with no paths.
    - `diffAddedFile`: `diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short --unified=3 --no-index -- /dev/null <path>`. It was `diff --no-index -- /dev/null <path>`.
    - `diffNameStatus`: `diff --no-color --no-relative --name-status -z [--cached] [--no-renames] [range] [--] [paths]`. It was `diff --name-status -z [--cached] [--no-renames] [range] [-- paths]`. The two flags follow `diff`, and `--` follows a range even with no paths.

## 0.16.0

### Minor Changes

- cde222c: Byte-exact output. `rawBytes(argv, opts)` and `rawBytesChecked(argv, opts)` on `Git` and `AsyncGit` return stdout as a `Buffer`, the bytes git wrote, for output that is hashed or replayed: a blob, `status -z` with names that are not UTF-8, `diff --binary` of a file in another encoding. `rawBytesChecked` fails as `rawChecked` does. They run on a new `bytesRunner` option on `Git` and `cliBackend`, which defaults to command-seam's bytes runner when no `runner` is given. A client given a `runner` and no `bytesRunner` throws `UnsupportedRequest` from both, so an injected runner is never bypassed. All three are experimental, as command-seam's bytes runners are. `input` is still a string.
  
  `statusEntries({ ignored: true })` adds `--ignored` and reports each ignored file as a `{ x: '!', y: '!' }` entry. `diffText(rev, { binary: true })` adds `--binary`, so a binary file's change is a patch `git apply` replays. `StatusEntriesOptions` is exported, and so are `spawnRunnerBytes`, `spawnRunnerBytesAsync`, `BytesCommandRunner` and `AsyncBytesCommandRunner` from command-seam.
  
  The experimental backend seam gets a `rawBytes` request kind, and the `statusEntries` and `diffText` requests take the optional `ignored` and `binary` fields. A backend that ignores them answers without ignored files and without binary patches.

## 0.15.0

### Minor Changes

- 912296d: Add `hashObject`, `mktree` and `updateRef` to `Git`, `AsyncGit` and the backend seam, so a commit can be written and a ref pointed at it without the index or a checkout.
  
  - `hashObject(content, { write })` runs `git hash-object [-w] --stdin` and returns the blob sha. `content` goes on stdin as UTF-8, with no `.gitattributes` filters. Binary content is not supported.
  - `mktree(entries)` runs `git mktree -z` and returns the tree sha. Each entry is `{ mode, type?, sha, path }`, and a non-recursive `lsTree` row fits. A mode git does not write, a type that does not match the mode, a sha that is not full, a name that is empty, `.`, `..`, has `/` or NUL, or appears twice, a name git reads as `.git` (any letter case, also after a backslash, and the NTFS and HFS+ spellings such as `git~1`, `.git.` and `.git` with a zero-width character inside), and a `.gitmodules` (or `gitmod~1`) that is not a file throw a `TypeError` before git runs. git does not check a submodule (`160000`) entry's sha.
  - `updateRef(ref, sha, { oldSha, reason })` runs `git update-ref [-m <reason>] <ref> <sha> <oldSha>`: it moves `ref` only while it holds `oldSha`, or with `oldSha: null` only while it does not exist. `oldSha` is required and must be a full sha. `ref` must be `HEAD` or start with `refs/`. A lost race throws.
  - A new example, `examples/orphan-commit.ts`, keeps data on an orphan branch with all four plumbing verbs.

## 0.14.0

### Minor Changes

- cb8eafc: `rebase` takes an `upstream` option: `git.rebase(onto, { upstream })` runs `git rebase --onto <onto> <upstream>`, replaying only the commits after `upstream`. Restacking a branch whose base was rewritten needs it, so the base's old commits are left behind instead of replayed onto its new ones.

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.13.0

### Minor Changes

- 25ccd9e: `submodules()` is a new read verb: the submodules the index records, as `{ path, commit }` rows (`git ls-files --stage -z`, the mode `160000` gitlink entries). It reads the index, not `.gitmodules`, and says nothing of whether a submodule is checked out; its directory holds a `.git` when it is. A path in conflict appears once. `git.soft.submodules()` answers `[]` on failure.

## 0.12.0

### Minor Changes

- e0aaba5: **Breaking:** `push` and `pushPorcelain` are now one verb. `push(remote, refspec | refspecs, { atomic, delete, forceWithLease })` runs `git push --porcelain` and returns the `PushReport` that `pushPorcelain` returned, with one result per ref. A rejected ref no longer throws: check each ref's `flag`, or `report.refs.some((r) => r.flag === '!')`. A failure that reaches no ref still throws, as before. `pushPorcelain` and `PushPorcelainOptions` are removed; rename the call to `push`.
  
  New `PUSH_REJECTIONS`: for every `PushRejection`, a one-line `message`, an `explanation`, a `hint` and a `docs` link into git's manual. The README's new "Rejection reference" section has the same text.
  
  New rejection `atomic-failed` for the other refs of a failed `--atomic` push (`atomic push failed`, `atomic transaction failed`), which were `other`.
  
  The push tests now also replay output recorded from git 2.47.3 and 2.56.0, before and after git 2.51 reworded the remote's reasons. `tests/fixtures/push/record-push.mjs` records a new version.

## 0.11.1

### Patch Changes

- 7fe7f51: `parseRemoteRepo` reads `ssh.github.com` (GitHub's SSH over port 443) and `www.github.com` as `github.com`, so a remote on either names the same repository as one on `github.com`.

## 0.11.0

### Minor Changes

- 82d9841: Add `cherry(upstream, head?)` and `commitTree(tree, { parents, message })` to `Git` and `AsyncGit`.
  
  - `cherry` runs `git cherry` and returns `{ sha, equivalent }` per commit on `head` that `upstream` lacks. Output it cannot read throws instead of being skipped. `soft.cherry` falls back to `[]`.
  - `commitTree` runs `git commit-tree` and returns the new commit's sha. It writes an object and no ref, and needs a git identity. A reply that is not a sha throws.
  - Both refuse a leading-dash revision before spawning, like the other revision-taking verbs.
- ebe0e0d: typed-git knows which git it runs, and which features need a newer one. The supported floor is git 2.34 (Ubuntu 22.04 LTS). One table, `GIT_FEATURES`, lists the features newer than that: `merge-tree --write-tree` (git 2.38), `merge-tree --merge-base` (2.40) and `worktree list -z` (2.36). The README's new "Git versions" section is checked against it.
  
  - A verb that uses one of these features runs `git --version` first and caches it per runner and per effective `PATH`. Other verbs never run it. The probe runs in the OS temp directory, and a failed probe names the verb that asked (`git worktree: …`) and is not cached. Concurrent `AsyncGit` callers share one probe, which runs with no caller's signal and a fixed 15 s limit; each caller waits under its own `timeoutMs` and `signal`. The first gated call can take up to the probe's time plus its own `timeoutMs`. `git.version()` and `await asyncGit.version()` return the parsed version, `{ major, minor, patch, text }`, for plain, Apple (`2.39.3 (Apple Git-146)`), Windows (`2.45.1.windows.1`) and rc builds.
  - **Breaking:** new `GitFailureKind` `unsupported-git`. On a git older than the feature, `mergeTree` fails with it before git runs ("merge-tree --write-tree needs git 2.38 or later; found 2.34.1."), where it failed as a generic `exit` with git's usage error. On a git older than 2.34, `worktrees()` and `mergeTree()` now fail as `unsupported-git` with the feature `typed-git`. `worktrees()` worked there before; a caller that used `git.soft.worktrees()` now gets `[]` on such a git, so do not read that `[]` as "no worktrees" where it matters. The failure carries `unsupported: { feature, needs, have }`. An exhaustive `switch` over `GitFailureKind` needs the new case. `git.try` returns it and `git.soft` falls back on it, like any other failure.
  - **Breaking:** `GitFailure.cause` is now optional (`CommandFailed | undefined`), as in `@osdlc/typed-gh`. It is absent only for `unsupported-git`, where git did not run. Read `error.cause?.result`.
  - `worktrees()` runs `worktree list --porcelain -z` on git 2.36 or later (#381). A path holding a newline parses, and `lockReason` is the reason as written, where it came back C-quoted. Older git runs the newline form as before.
  - **Breaking for fake runners:** a `CommandRunner` behind `worktrees()` or `mergeTree()` is now also asked for `["--version"]`. To migrate, pin the version with the new `gitVersion` option: `new Git(cwd, { runner, gitVersion: '2.55.0' })` or `cliBackend({ runner, gitVersion: '2.55.0' })`. Gated verbs then use it and never run `git --version`, `version()` returns it, and `at()` keeps it. It takes `'2.55.0'` or a whole `git version …` line, and throws a `RangeError` at construction for anything else. A fake without the pin must answer `--version` with `git version <x.y.z>`; output that is not a version line fails as `exit`.
  - `cliBackend` does the version check. A backend other than the CLI gets every request unchecked, and answers the new `version` request kind itself (`partialBackend` rejects it with `UnsupportedRequest` when it is not implemented).
  - New exports: `GIT_FEATURES`, `GIT_FLOOR`, `gitSupports`, `parseGitVersion`, `compareGitVersions`, and the types `GitVersion`, `GitFeature`, `GitFeatureSpec`, `GitRelease` and `UnsupportedGit`.

## 0.10.0

### Minor Changes

- da5e6a3: New: `parseRemoteRepo(url)` reads a git remote into `{ host, owner, repo }` (type `RemoteRepo`), or null when it names no project. It reads a known host through `parseGitUrl` first (so shorthand reads as GitHub and a GitLab nested group stays whole in `owner`), then any other host through `parseRemoteUrl`, so a GitHub Enterprise or self-hosted Forgejo remote answers too. `host` is lower-cased and has no port. It is on the root entry, not `./client`.
  The result gate, the `try` proxy, the start of `classifyGitFailure` and the leading-dash guard now use `@osdlc/command-seam`'s `runFailed`, `tryMethods`, `methodFacade`, `classifyFailed` and `notAnOption`. Nothing a caller sees changes: the same failures, the same `TypeError` and message for a positional that starts with `-`.

### Patch Changes

- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0

## 0.9.0

### Minor Changes

- b835ae4: Behaviour change: `mainCheckout()` now answers null for a bare store with no main checkout, instead of the store's parent folder. When the common dir is not `<checkout>/.git` (a submodule, a `--separate-git-dir` clone), it reads `core.worktree`, this checkout when the cwd is the main worktree, or the first non-bare `worktree list` entry.
  `branches()` lists `refs/heads/` names, so a branch that shares its name with a tag is no longer reported as `heads/<name>`. `statusEntries()` skips the source field of a rename or copy in the worktree column too, so the entry after it is no longer misread. `parseRepoRef` reads a GitLab page in a nested group (`…/group/sub/repo/-/…`) as the whole project path, and still reads a GitHub page whose path holds a `-` segment. `parseRemoteUrl` answers null for a `file://` URL and strips `.git` from `repo.git/`. `scanForCheckouts` on a folder that is itself a checkout answers that folder alone.
- fdef74f: New verbs and verb options, on both `Git` and `AsyncGit`, for operations that needed `raw` before:
  
  - `worktreeAdd(path, { branch, resetBranch: true })` is `worktree add -B`: create the branch, or reset an existing one. This is the same shape as `checkout`'s `resetBranch`. `resetBranch` without `branch` throws a `TypeError`.
  - `commit({ ..., paths })` appends `-- <paths…>`, with every message source, so only those paths are committed. An empty `paths` throws a `TypeError`, because git would commit everything staged.
  - `push(remote, refspec, { delete: true })` is `push --delete`, and combines with `forceWithLease`.
  - `hasStagedChanges()` is `diff --cached --quiet`: `true` for exit 1, `false` for exit 0, and a throw for anything else. On an unborn HEAD the index is compared against the empty tree. `git.soft.hasStagedChanges()` falls back to `false`.
  - `showAtRevChecked(rev, path)` runs the same `show` as `showAtRev`, but a missing path throws the classified failure instead of returning `null`.
  - `remoteSetHead(remote, { branch } | { auto: true } | { delete: true })` and `remoteSetBranches(remote, branches, { add })`. An empty `branches` throws a `TypeError`.
  - `gc({ auto, aggressive, prune, quiet })`, where `prune` is a date string or `false` for `--no-prune`.
  
  The new option types `WorktreeAddOptions`, `PushOptions`, `RemoteSetHeadOptions`, `RemoteSetBranchesOptions` and `GcOptions` are exported. `GitRequest` and `GitResults` gain the `hasStagedChanges`, `showAtRevChecked`, `remoteSetHead`, `remoteSetBranches` and `gc` kinds.
  
  Fixed: `worktreeAdd` and `checkout` now refuse a `branch` that starts with `-`, as every other positional value already was. `worktree add` passes the name to a child `git branch`, so `worktreeAdd(path, { branch: '-M', resetBranch: true, startPoint: 'x' })` used to rename the current branch to `x` before failing.

### Patch Changes

- Updated dependencies [b835ae4]
  - @osdlc/command-seam@0.13.0

## 0.8.2

### Patch Changes

- f013f38: The default runners now find `git` and `gh` on absolute `PATH` entries only, and spawn the absolute path found. Before, a bare `git` or `gh` was spawned by name with the child's `cwd` set to the checkout, so a file of that name in the checkout could run in place of the real binary: on Windows, where a bare name is searched in `cwd` first, and on every platform through a relative or empty `PATH` entry. A binary that is not found on an absolute entry fails as a missing binary (`not-installed`). typed-gh's `defaultRunnerFactory` does the same lookup. An injected runner is unchanged.
- Updated dependencies [f013f38]
  - @osdlc/command-seam@0.12.1

## 0.8.1

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0

## 0.8.0

### Minor Changes

- 1a44195: New `pushPorcelain(remote, refspec, { atomic, forceWithLease })` on `Git` and `AsyncGit`. It runs `git push --porcelain` and returns one result per ref: `{ src, dst, flag, summary, rawReason }`. A rejected ref (`flag: '!'`) also has a typed `rejection` and the remote's `detail` line, and checking `flag` narrows the type. `rejection` is one of `stale`, `non-fast-forward`, `tag-exists`, `already-exists`, `ref-conflict`, `lock-failed`, `hook-declined` or `other`, so you no longer read git's stderr to learn why a push failed. The reason is read from git's text, including the remote's `cannot lock ref` line, not from the local git version. So the old and new wordings, such as `(failed to update ref)` from older git and `(refname conflict)` from git 2.53 and 2.54, map to the same value. A failure that reaches no ref, such as an unknown remote, a network or auth problem, or a local pre-push hook, still throws the classified failure. `forceWithLease` also takes one lease per ref. `refspec` takes a list. An empty lease list throws a `TypeError` rather than pushing with no lease.

## 0.7.2

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0

## 0.7.1

### Patch Changes

- Updated dependencies [910deca]
  - @osdlc/command-seam@0.10.0

## 0.7.0

### Minor Changes

- b5aac07: When a git call fails and throws a `FailureError`, the error's `message` now starts with the git command, for example `git push: The remote 'origin' does not exist or is not a git repository.`, followed by the hint. Before, the message had no command, so code that ran several git calls in one `try` could not tell which one failed. `failure.message` is unchanged.
  
  The new `describeGitFailure(failure)` builds the same `git <verb>: <message> <hint>` line for a failure returned by `git.try.*`.
  
  If your code matches on the text of a thrown git error's `message`, it will now see the `git <verb>: ` prefix. Match on `error.failure.kind` instead.

### Patch Changes

- 41ef520: Fix two type errors under TypeScript 5.9. The emitted `outcome.d.ts` failed with TS2536, because `Soft<C>` used a key on `Triable<C>` that TS 5.x could not prove valid. The source failed with TS2322, because `Git.soft` and `AsyncGit.soft` inferred `this` instead of the class type. A new `typecheck:ts59` script checks the package under 5.9.

## 0.6.0

### Minor Changes

- d9b0f77: **Breaking:** typed-git's plain door throws the classified failure, as typed-gh's does. A failed git call (any verb, `rawChecked`) now throws a `FailureError` whose `failure` is the `GitFailure` and whose `failure.cause` is the `CommandFailed`, where it threw the `CommandFailed` itself. The bare `CommandFailed` had only command-seam's generic `exit` kind, so a signed-out `git push` exited 1 from `runMain` instead of 23. Read `error.failure.argv` and `error.failure.cause.result` where you read `error.argv` and `error.result`.
  
  New `GitFailureKind` `tls`: `unable to access … SSL certificate problem` is no longer `remote-unreachable`. The host answered, so retrying cannot help until the system clock, the CA certificates or the remote's certificate is fixed. `@osdlc/cli-tool` numbers `tls` 23, with the other "fix it" failures; `@osdlc/pr-update` accounts for it in its exit-table check and reads a push failure through the `FailureError`'s cause.
- d9b0f77: **Breaking:** `git.try.*` returns `Result<T, GitFailure>` from `@osdlc/result`. `GitOutcome` is removed. The error is a classified `GitFailure` (`kind`, `message`, `hint`, `detail`, `argv`, `exitCode`) and its `cause` is the `CommandFailed`; read the raw result at `error.cause.result`. `kind` is a `GitFailureKind`: every `@osdlc/command-seam` failure kind (`not-installed` carries the hint `Install git from https://git-scm.com.`), plus `not-a-repo`, `no-remote`, `remote-unreachable` and `not-authenticated`, read from git's stderr. `classifyGitFailure(commandFailed)` is exported. The plain verb (throws `CommandFailed`) and `git.soft.*` are unchanged. `@osdlc/result` is now a dependency.
- d9b0f77: A git failure with an HTTP status is no longer `remote-unreachable`. `unable to access … The requested URL returned error: 401` or `403` is `not-authenticated`, and `404` is the new kind `not-found` (`GitFailureKind` gains it), so a script that retries on `remote-unreachable` does not loop on a permission or wrong-URL problem. A refused connection, a DNS failure and a timeout stay `remote-unreachable`. The `try` and `soft` doors recognise a thrown `CommandFailed` by shape, so two installed copies of `@osdlc/command-seam` agree.

### Patch Changes

- fb712e0: Ship the compiled `dist/` only. The `bun` export condition and the TypeScript source are no longer in the package, so Bun, Node and every bundler load the same compiled ESM and `.d.ts` files. Bun still works through the compiled `dist/`.
- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
- Updated dependencies [d9b0f77]
  - @osdlc/command-seam@0.9.0
  - @osdlc/result@0.1.0

## 0.5.3

### Patch Changes

- 4d13bd9: The Apache-2.0 licence file now names the same copyright holder as the MIT file: sksizer. It said "Sizer LLC".

## 0.5.2

### Patch Changes

- Updated dependencies [ac5f0d1]
  - @osdlc/command-seam@0.8.0

## 0.5.1

### Patch Changes

- e6af15f: The fixes from the first-release review. CI published 0.5.0 from the code as it was moved into this repository, before these fixes. This release changes 0.5.0 as listed below. Some changes break callers of 0.5.0. They are marked `Breaking:`. This is an exception to the rule that breaking changes ship in a new minor: the version stays on 0.5 to match the Rust twin, the crate `typed-git`, which keeps the same major and minor version.
  
  - Breaking: the licence is now `MIT OR Apache-2.0`, with `LICENSE-MIT` and `LICENSE-APACHE`. 0.5.0 was `MIT`.
  - `engines.node` is now `^22.22.2 || ^24.15.0 || >=26.0.0`, the range `hosted-git-info` needs.
  - The package is supported on macOS, Linux and Windows. CI runs Linux and macOS. Windows is not tested in CI yet. The tested minimum git is the oldest git CI runs: 2.55.0 on 2026-10-20.
  - Breaking: 42 verbs throw a `TypeError` before git runs when a ref, remote, URL, path, ref pattern or config key argument starts with `-`. This stops a value like `--upload-pack=...` or `--output=<file>` from reaching git as an option. In `log` this covers `rev`, `range` and each `notRefs` entry. In `diffNameOnly` and `diffStat` it covers each `rangeArgs` token. The message is `typed-git: <verb>: <param> must not start with "-" (got "...")`. `try` and `soft` do not catch it. On `AsyncGit` with `cliBackend` it is a rejection, and a backend that is not the CLI gets the request unchecked. `revParse` is not guarded, because it passes flags on by design. Paths still go after `--`. To pass a path that starts with `-`, write `./-name`. For the previous branch, write `@{-1}` instead of `-` in `checkout` and `merge`.
  - `grep` passes its pattern with `-e`, so a pattern that starts with `-` is searched for. Before, git read it as an option.
  - Breaking: `diffText` follows the failure contract. It declares no absent exit codes. A bad rev (exit 128) and a directory outside a repository (exit 129) throw `CommandFailed`, and `git.try.diffText` gives `{ ok: false }`. An empty string now means only that nothing differs. Callers that read `""` as "no diff" on a failure must handle the throw.
  - Breaking: `diffAddedFile` follows the contract. Exit 1 with output is success. Exit 1 with empty output (a path git cannot read) and exit 2 throw `CommandFailed`. Before, both gave `""`.
  - Breaking: `soft.configRemoveSection` is removed, from the soft table and the `Soft` type. The plain verb still returns `false` when there is no such section.
  - Breaking: `gate` and the `GitVerb` type are no longer exported from `.` or `./client`. `REF_FORMAT` and `parseRefRows` stay.
  - Breaking: `checkoutSide(side, [])` returns without running git. Before, it threw on git's exit 128.
  - `merge`, `rebase` and `rebaseContinue` run with `LC_ALL=C`, over the client, backend and call `env`. `fastForward`, `alreadyUpToDate` and `conflicts` no longer change with the caller's locale.
  - `remotes()` on `Git` and `AsyncGit`, soft form too. `remote()` still works and is deprecated. It will be removed at 1.0.
  - Call options (`timeoutMs`, `env`, and `signal` on the async side) are now taken by every method: `diffText(rev?, opts)`, `diffAddedFile(relPath, opts)` and `revParse(...args, opts)`, where a trailing non-string argument is the options object.
  - New exported types from `.` and `./client`: `StatusEntry`, `CleanOptions`, `DiffCheckOptions`, `DiffCheckResult`, `CommitFlags` and `DiffTextOptions`.
  - `./testing` exports `MakeOriginAndCheckoutOptions`, `OriginAndCheckout`, `MakeBareAndWorkerOptions` and `BareAndWorker`.
  - `GitBackend`, `GitRequest`, `GitResults` and `partialBackend` are marked `@experimental`. They may change in a minor release, because each new verb adds a request kind. The `configGet` and `remoteGetUrl` requests now carry `scope` and `push`. A backend must honour them or reject.
  - The README is rewritten. It now says that `./client` leaves out the URL parsers and the checkout walks, and so does not load `hosted-git-info`.
  - `configGet` takes `{ scope }` (`'local'`, `'global'` or `'system'`), the same scope `configSet` takes. The new `ConfigScope` type names it.
  - Breaking: `configGet` throws a `TypeError` before git runs when the key has no section or no name: no `.`, or a leading or trailing `.`. git exits 1 for such a key, and 0.5.0 read that as unset and returned `null`. `configGetAll` and `configGetBool` check the same.
  - `configGetAll(key, { scope })` returns every value of a key, verbatim, and `[]` when the key is unset.
  - `configGetBool(key, { scope })` returns the key read as a boolean by git (`config --type=bool`), and `null` when it is unset. A value git cannot read as a boolean throws.
  - `remoteGetUrl` takes `{ push }` for the push URL. `remoteGetUrls(name, { push })` returns every URL of a remote, and `[]` for an unknown remote.
  - `remoteHead(remote)` asks the remote for the branch its HEAD points at (`ls-remote --symref`). It returns the full refname, or `null` when the remote names none.
  - `gitDir()` returns this worktree's own `.git` directory as an absolute path, or `null` outside a repository.
  - `clone` takes `mirror`, `singleBranch` and `noTags`. `fetch` takes `depth` and `noTags`. With `mirror`, `noTags` has no effect and `singleBranch` holds for the clone only.
  - Breaking: `clone` and `fetch` throw a `TypeError` before git runs when `depth` is not a positive integer. Before, git refused it and the call threw `CommandFailed`.
  - Call options take `maxOutputBytes` on both clients, and `cliBackend` passes it to its runner.
  - Breaking: a result whose output was cut short (`outputIncomplete`, at the output cap or a timeout) now throws `CommandFailed`, from every verb and from `rawChecked` on both clients. Before, the cut-short output was parsed as the answer.
  - New exported types from `.` and `./client`: `ConfigScope`, `ConfigGetOptions` and `RemoteGetUrlOptions`.

## 0.5.0

Published to npm on 2026-10-20 by CI, from the code as it was moved into
osdlc/osdlc. Licence `MIT`. It was the first npm release. The package was
first called `easy-git` and was never published under that name.

Two additions were made at the move:

- `checkIgnoreVerbose(paths)` (sync and async): the matching ignore rule for each path, as
  `{ path, source, line, pattern }` (`git check-ignore -v --stdin -z`).
- `diffTree` option `findRenames` (`-M`): report a move as one rename record with its source
  path. Off by default, so existing calls are unchanged.

The rest of 0.5.0 was made before the move:

### Changed

- **BREAKING:** `push` `forceWithLease` takes a structured `ForceLease` (`{ ref, expect }`,
  `expect: null` for "ref must be absent") instead of a pre-formatted
  `<ref>:<sha>` string; callers no longer build the lease spelling, and an
  empty ref or oid is refused. `forceWithLeaseArg(lease)` is the exported pure
  formatter. Hard cutover: the string form is gone.

- **BREAKING:** `add` always puts `--` before the paths, so a path starting with `-` is
  staged as a path, not read as an option. Before, `--` came only with
  `intentToAdd`. A caller that passed a flag in the list (`['-A', '.']`) must
  now use the `all` option instead.

### Added

`runner` on `Git` and `backend` on `AsyncGit` accept an explicit `undefined`
(same as omitting), so an optional runner passes straight through.

`git.soft.*` — the tolerant door. Every verb that returns `null`, `[]` or
`false` for absence returns that value when git fails instead of throwing, on
both `Git` and `AsyncGit`, from one shared table. `false` is the fallback for
boolean verbs too, so `soft.isDirty` reads a broken repo as clean; do not gate a
destructive action on it. `statusPorcelain()` strips a trailing `\r` from each
line, for every caller: the plain verb, `try` and `soft` alike.

`remoteOwnerRepo(remote = 'origin')` on `Git` and `AsyncGit` — the
`{ owner, repo, host, port }` a remote's URL names, or null when there is no
such remote or the URL names no project. Backed by `parseRemoteUrl`, a
host-agnostic clone-URL parser (self-hosted hosts included, port carried)
that, unlike `parseGitUrl`, is on the `./client` entry.

`commit({ messageStdin })` — `git commit -F -` with the message on stdin, so
no temp file is needed. `CommitOptions` is now a union: `message`/`body`,
`messageFile` and `messageStdin` are mutually exclusive in the types (a
`messageFile` with `body` no longer type-checks; it was silently ignored).

`configRemoveSection(name)` — `git config --remove-section`, returning false
when the section was absent rather than failing.

`lsFilesTagged()` — tracked files with their `ls-files -v` tag. The tag is
the only place git shows the skip-worktree (`S`) and assume-unchanged
(lowercase) flags, which hide edits from `status`. `lsFiles` takes
`directory` for `--directory`. `Worktree` rows carry `locked` and
`lockReason`, read from the porcelain `locked` line.
`deleteRef(ref, { expected })` — `update-ref -d <ref> <expected>`, which
deletes `ref` only while it still points at `expected`. A branch delete
judged minutes earlier then cannot take commits pushed in between.

`statusEntries()` — every changed or untracked file from
`status --porcelain -z --untracked-files=all`, as `{ x, y, path }`. A rename
yields one entry with its destination path.

`diffCheck({ paths })` — `git diff --check` as `{ ok, output }`. Findings come
back as `ok: false`; only a git failure throws.

`clean({ directories })` — `git clean -f`, or `-fd` with `directories`.

`add(paths, { intentToAdd })` — `--intent-to-add`.

`diffStat({ rangeArgs, paths })` — the `git diff --stat` summary as raw
stdout, on both clients.

## History before the first npm release

These versions were not published.

### [0.4.0] - 2026-09-12 (unpublished)

#### Added

`mainCheckout()` — the primary checkout that owns this working directory, or
null outside a repository. Correct from inside a linked worktree, which is
the whole reason it is worth a method: `gitCommonDir()` is worktree-aware and
absolute, so its parent is the answer in both cases. Three consumers had
worked that out separately and written the same two lines, each with its own
comment explaining why the dedicated verb rather than `revParse`.

`symbolicRef(ref)` — what a symbolic ref points at, or null when it is not
one. `absent: [128]` because "not a symbolic ref" is the ordinary answer for
`refs/remotes/<remote>/HEAD`, which is unset in any clone whose remote HEAD
was never fetched. Callers were reaching for `raw()` and reading the exit
code, which is the escape hatch this package tells them to avoid.

`discoverCheckouts(dir, opts?)` and `scanForCheckouts(dir, opts?)` — the
checkouts under a directory, sorted; the second also reports what the walk
cost. A pure filesystem walk beside `checkoutRoot`: it descends through
directories that are not checkouts and stops at the ones that are, which is
the shape of "where a person keeps their repositories" — an owner directory
per GitHub org, a folder per client. Stopping at a checkout is also what
keeps it cheap, since `node_modules` and vendored trees sit below one.

Three bounds keep a search root pointed at the wrong place from becoming a
full-disk walk: dotted children are skipped, `maxDepth` (default 3) stops the
descent, and past `warnAfter` directories (default 10,000) `onWarn` fires
once — a line on stderr unless the host passes its own. The warning is
mid-walk on purpose: a walk that takes a noticeable amount of time should say
why while it is still happening. `CheckoutScan` carries `directoriesScanned`
and `depthLimited` alongside the results, so a caller can report the cost or
notice that the depth cap is why a repository is missing.

A linked worktree answers like a checkout, since both carry a `.git` entry; a
caller wanting one row per repository resolves each through `mainCheckout()`
and de-duplicates.
`parseRepoRef` — any reference a person might paste (a clone URL, the page
of a pull request or a file, a bare `owner/repo`) reduced to one coordinate
and one clone URL. `parseGitUrl` refuses web pages because it reads
`/pull/12` as part of the project path; this retries an http(s) input with
its path cut to `/<owner>/<repo>`, so the repository survives whatever page
it was copied from. An explicit protocol is kept; shorthand takes the
`protocol` argument.

`mergeTree` — `git merge-tree --write-tree`, which answers "would this merge,
and where would it conflict" against the object database alone: no index, no
checkout, no worktree. Predicting every open PR's merge across a large
repository costs seconds; checking each one out to learn the same thing costs
minutes, and most of them merge cleanly. The `tree` it returns is a real
object, so a clean prediction is also the answer — a caller that only needs
the merge commit never checks anything out.

Its conflict list is authoritative, unlike `merge`'s: git names the paths in a
machine-readable section rather than in translatable prose, so there is no
follow-up `lsFilesUnmerged` to make. The verb passes `-z` because git
otherwise C-quotes any path that needs it, and a caller matching those strings
against real paths silently misses the files most worth attention.

`merge-tree` sets the same trap as `merge`: measured against git 2.50.1, a
conflict and a name it cannot merge both exit 1, and only stdout separates
them.

#### Changed

- `Git.push` / `AsyncGit.push` accept `forceWithLease: string`, matching the
  verb, which has taken the pinned `<ref>:<sha>` form since it was written.
  The clients narrowed it to `boolean`, so the only form that actually
  protects against a concurrent push was unreachable through them: a bare
  `--force-with-lease` compares against the remote-tracking ref, which a fetch
  earlier in the same process may have just updated.

#### Fixed

A git that never ran read as a declared absence. The subprocess seam reports
`exitCode: 1` for a child that never gave one — `git` missing from PATH, a
timeout kill, an abort — and 1 is the absence code of half the verb table, so
`configGet` answered null, `checkIgnore` an empty set, `isAncestor` and
`hasHistory` false, for a git that had not been consulted. `gate` now throws
`CommandFailed` on any result the seam flagged `neverExited`, whatever the
verb declares.

`diffTreeNumstat` truncated a path containing a TAB. The `--numstat -z` record
is `<added>\t<deleted>\t<path>` with the path half raw — `-z` turns off git's
quoting — and the parser split on every tab, so a file named `a<TAB>b.txt` came
back as `a`. It now splits at the first two tabs only.

`AsyncGit.merge`, `.rebase` and `.checkout` spread their whole option bag into
the `GitRequest`, so `signal`, `timeoutMs` and `env` rode into a value that is
documented as serializable data — a backend that clones or logs a request threw
`DataCloneError` on the `AbortSignal`. They now split the bag like every other
method.

A `CommandFailed` raised from inside a verb's `parse` — `aheadBehind` on
unreadable stdout, `merge`/`rebase`/`rebaseContinue` on a refusal — reported the
verb's bare argv, dropping a repository-bound client's `--git-dir`/`--work-tree`
prefix that every exit-code failure already reports. `GitVerb.parse` now takes
the argv that ran as its second argument and those sites report it.

### [0.3.0] - 2026-09-01 (unpublished)

#### Added — integration verbs, and a fourth thing an exit code can mean

`merge`, `mergeAbort`, `rebase`, `rebaseAbort`, `rebaseContinue`,
`lsFilesUnmerged`, `checkout`, `checkoutSide`.

The client could ask where a branch stood but not move it, so every caller
that needed a merge reached for `raw()` and hand-parsed git's prose.

`merge` and `rebase` declare `absent: [1]`: a conflict is the outcome the
caller asked about, not a failure to report. They return
`{ status: "clean", … } | { status: "conflict", conflicts }`.

The exit code alone cannot carry that. Measured against git 2.50.1: **`git
merge` on an unresolvable ref exits 1, exactly like a conflict** (`rebase` exits
128 there, so the two verbs do not even agree); "would overwrite local changes"
exits 2; a merge already in progress, unrelated histories, and being outside a
repository all exit 128.
What separates a conflict from a refusal is that a conflict writes its report
to stdout and a refusal writes nothing there — a structural signal, not a
string match, because git's messages are translatable and a locale must not
change what an outcome means. An exit-1 refusal throws like any other broken
invocation.

The outcome's `conflicts` is git's own report and is documented as a summary:
rename/rename and rename/delete have no parseable form in it. `lsFilesUnmerged()`
is the authoritative list, and its stage detail is what distinguishes
both-modified (1/2/3) from we-deleted (1+3) and they-deleted (1+2) — a
resolver that assumes both-modified deletes files.

`checkoutSide` documents the edge git leaves: on a path that is not conflicted
it exits 0 and does nothing, so there is no error to catch.

#### Changed

- **`push` accepts a pinned lease.** `forceWithLease` widened from `boolean`
  to `boolean | string`; a string becomes `--force-with-lease=<ref>:<sha>`.
  The bare flag trusts whatever the local remote-tracking ref says, and a
  background fetch can quietly bring that up to date — after which the lease
  vetoes nothing and a concurrent push is erased.

### [0.2.0] - 2026-09-01 (unpublished)

#### Breaking — queries now throw on failure

A query used to fold every non-zero exit into its absence value (`null`, `[]`,
`false`). That made "git broke" indistinguishable from "nothing there", and
turned a failing guard into a passing one.

Every verb now declares the exit codes that mean *absence* for that verb —
`config --get` exits 1 for an unset key, `check-ignore` exits 1 for "none
ignored", `merge-base` exits 1 for unrelated histories. Those still return the absence
value. **Any other non-zero exit now throws `CommandFailed`**, carrying the
argv and the full result.

Call sites that read a value are unchanged: `git.currentBranch() ?? "detached"`
still reads exactly the same. Call sites that *tolerated* failure must move to
the new inspection door:

```ts
const r = git.try.topLevel();          // { ok: true, value } | { ok: false, error }
if (!r.ok) return fallback;            // r.error is a CommandFailed
```

`git.try.*` mirrors the whole client surface, sync and async (async returns a
promise of the same union). It reports **failures only** — a declared absence
is `{ ok: true, value: null }`, because absence is an answer.

`raw()` and `rawChecked()` are unchanged.

Specific behaviour changes to check for at your call sites:

- `revParse()` **throws** on a rev that does not resolve, unless you pass
  `--verify --quiet` (the flags under which git reports a missing ref as exit
  1 rather than 128). Those flags are about **refs**: for a non-ref query
  (`--is-inside-work-tree`, `--git-common-dir`) they mean nothing, so outside a
  repository `revParse` throws there too. `topLevel()` and `gitCommonDir()` are
  unaffected — they are their own verbs and still return `null` outside a
  repository, because for those two questions "not a repository" is a genuine
  answer.
- `lsRemote()` **throws** when the remote is unreachable (previously `null`).
  Its return type is now `RemoteRef[]`, not `RemoteRef[] | null`.
- `checkIgnore()` **throws** outside a repository (previously an empty `Set`).
  Exit 1 — "none of these paths are ignored" — still returns an empty `Set`.
- `statusPorcelain()`, `branches()`, `worktrees()`, `currentBranch()`
  **throw** outside a repository (previously `[]` / `null`).
- `mergeBase()` returns `null` only for unrelated histories (exit 1); a rev
  that does not resolve now throws.
- `objectExists()` is unchanged: it is a predicate, and both "missing object"
  (exit 1) and "unparseable name" (exit 128) remain `false`. **Do not use it as
  a repository-health probe** — see *Known limits*.
- `gitCommonDir()` now returns an **absolute** path (it passes
  `--path-format=absolute`). Bare `--git-common-dir` answers relative to the
  cwd — literally `.git` from a primary checkout — and every caller was
  re-anchoring it with `resolve(base, common)`. A caller that still wraps it in
  `resolve()` is correct but redundant; `resolve()` on an absolute path is
  idempotent.
- `Worktree` gains **`bare: boolean`**, read from the literal `bare` line
  `worktree list --porcelain` prints. Consumers were inferring it from
  `head === null`; that agrees with the porcelain today, but only by accident
  of what else prints a HEAD line (an unborn-HEAD checkout reports an all-zero
  HEAD, a prunable entry keeps the one it had). A structural type match on
  `Worktree` needs the new field.
- `CommandFailed` from a client bound with `gitDir` / `workTree` now reports
  the **prefixed** argv (`--git-dir=… --work-tree=… add -A .`), not the bare
  verb argv. A failure from such a client used to name no repository at all,
  which is the one thing the reader needs when several clients drive several
  stores. `gate(verb, result, argv?)` takes the argv to report; both clients
  pass what they actually ran.
- `GitVerb.checked` is **gone**. A mutation is exactly a verb with
  `absent: []`, so the two fields could contradict each other and one of them
  had to go. A custom `GitVerb` sets `absent` instead.
- `GitRequest` gains `topLevel` and `gitCommonDir` kinds. They were `revParse`
  with fixed args, which can no longer be right: 128 is an answer for them and
  a failure for `revParse`. A `partialBackend` that answered `revParse` on
  their behalf must handle the new kinds.

#### Added

- **Tier 1 verbs**, all declaring `absent: []` — no exit code is an answer, so
  a failure cannot read as an empty result:
  - `lsFiles({ cached, others, excludeStandard, paths })` — always `-z`, so no
    caller inherits git's quoting of unusual paths.
  - `forEachRef(pattern, { format, sort, count })` returning lines verbatim,
    plus the composed `refs(pattern)` giving `{ sha, ref }` rows in
    `ls-remote`'s shape. `pattern` takes one string or many.
  - `diffNameOnly({ cached, diffFilter, rangeArgs, paths })` — `rangeArgs` is
    argv tokens, so both `[base, "HEAD"]` and `["base...HEAD"]` are sayable.
    Named `rangeArgs`, not `range`, because `range` is a single string on
    `diffNameStatus` and `log`.
  - `diffNameStatus({ cached, range, noRenames, paths })` returning
    `DiffEntry[]`. The status token is verbatim (`R100`, not `R`) and a
    rename reports its DESTINATION path — a rename record is three NUL fields,
    not two, and a parser that pairs fields mislabels everything after the
    first one.
  - `log(opts)` returning **raw stdout, unsplit and untrimmed**. Callers frame
    their own records with `%x1e` / `%x1f` and interleave `--name-status`
    blocks, so line-splitting would destroy their data. `absent: []` is
    deliberate: an empty repository exits 128, the same code a corrupt one
    gives, so probe `hasHistory()` first or use `git.try.log()`.
- **Tier 2 verbs.** Two declare an absence code; the rest declare `absent: []`:
  - `lsTree(rev, { recursive, long, paths })` returning `TreeEntry[]`
    (`{ mode, type, sha, sizeBytes, path }`). Always `-z`. `sizeBytes` is set
    only for a blob under `long`. A rev that does not resolve throws, so an
    unreadable rev cannot read as "the tree is empty".
  - `diffTree(rev, { root, noRenames, paths })` — one commit's changes, sharing
    `diffNameStatus`'s parser and its `DiffEntry` rows exactly. Pass `root` for
    a commit that may be the first: without it a root commit reports **nothing**
    at exit 0.
  - `grep(pattern, { extendedRegexp, lineNumber, noColor, paths })` —
    **`absent: [1]`**, because `git grep` exits 1 for "no matches". A real
    failure is 128 (not a repository, an unbalanced regex) or 129 (a usage
    error) and throws. A pathspec matching no file also exits 1; git offers
    nothing to separate that from "no matches".
  - `isAncestor(a, b)` — **`absent: [1]`**. A genuine "no", whether the two
    have diverged or share no history, is 1; a rev that does not resolve is 128
    and throws, so a typo can no longer read as "not an ancestor".
  - `aheadBehind(base, tip)` returning `{ ahead, behind }`. The verb owns the
    field order: git prints the LEFT count first, and left is `base`, so that
    number is *behind*.
  - `configSet(key, value, { scope })` — the missing twin of `configGet`.
  - `init(path?, { bare, initialBranch, quiet })`; `path` defaults to the
    client's `cwd`.
  - `worktreeMove(from, to, { force })` — the one gap in the worktree family.
- **Options on existing verbs**, all leaving the previous argv byte-identical
  when they are absent:
  - `statusPorcelain({ paths })`.
  - `add(paths, { all, update })` — the verb could not express `git add -A`.
  - `commit({ body, amend, noVerify, signoff })`. `body` emits a second `-m`,
    which git renders after a blank line; it is ignored under `messageFile`,
    since git rejects `-F` with `-m`.
  - `lsRemote(remote, pattern?, { heads, tags })`.
- `DiffEntry` gains **`from`** — the SOURCE path of a rename or copy, set only
  on an `R`/`C` record. git already emitted it as the third field of those
  records; dropping it threw away the only half a caller reconciling paths
  across a rename can use. `diffTree` reports it too.
- `fetch` gains `quiet` and `noWriteFetchHead`, and takes an array of
  refspecs.
- **Ref, remote and line-count verbs**, on both clients:
  - `resolveRef(ref)` — `rev-parse --verify --quiet`, **`absent: [1]`**: a ref
    that does not resolve is `null`, an unreadable store still throws. Callers
    were spelling those two flags by hand.
  - `hasHistory()` — `resolveRef("HEAD") !== null`, the repository-health
    probe. **Not** `objectExists("HEAD")`, which folds a corrupt store into
    "nothing here yet".
  - `headRef()` — `rev-parse --abbrev-ref HEAD`, `absent: []`. Reports the
    literal `"HEAD"` on a detached HEAD, where `currentBranch()` answers
    `null`; an unborn HEAD exits 128 and throws.
  - `remote()` — configured remote names; `[]` when there are none.
  - `remoteGetUrl(name)` — **`absent: [2]`**, which is git's code for an
    unknown remote (not 1, not 128), so a missing remote is `null`.
  - `remoteAdd(name, url)`.
  - `logLines(opts)` — `log` plus a non-blank-line split, for a
    one-record-per-line format. `log` itself is unchanged and still returns
    raw bytes.
  - `diffTreeNumstat(rev, opts)` — `diff-tree --numstat -z`, returning
    `NumstatEntry[]` (`{ path, linesAdded, linesDeleted }`, `null` counts for a
    binary file). A separate verb rather than a `diffTree` option because git
    rejects `--numstat` together with `--name-status`.
- `git.try.*` — the inspection door, on both `Git` and `AsyncGit`.
- `GitOutcome<T>` — `{ ok: true; value: T } | { ok: false; error: CommandFailed }`.
- `GitVerb.absent` — the per-verb declaration of legitimate absence codes.
- `gate(verb, result, argv?)` — the library's single throw site, exported so a
  custom backend enforces the same contract the CLI one does. `argv` overrides
  what a `CommandFailed` reports, so a repository-bound client names the store
  it hit.
- `env` on `raw()` / `rawChecked()`, on `GitCallOptions`, and on every
  client method.
- **Client-level `env`** — `new Git(cwd, { env })` and `cliBackend({ env })`.
  Entries merged over the parent environment on *every* call the client makes,
  under any per-call `env`, and carried through `at()`. Binding an identity or
  a `GIT_SSH_COMMAND` once beats threading it through every call site, which is
  how one call quietly gets missed.
- `gitDir` / `workTree` on the `Git` constructor and on `cliBackend()`.
- `Worktree.bare`, read from the porcelain's literal `bare` line.
- **`./testing` grew the options that let it serve its own purpose.** It could
  not previously build the fixtures two consuming packages needed, and both
  hand-rolled instead:
  - `IDENTITY` is exported, so a date-asserting suite reads the pinned values
    rather than re-declaring an identity and hoping the two agree.
  - The identity is bound as the fixture client's **client-level `env`** rather
    than threaded per call. That fixes a real bug: `commit()`'s internal
    `rev-parse` did not get it, unlike the `add` / `commit` above it.
  - `makeGitFixture({ dir, parent, identity, prefix, initialBranch, bare })` —
    `dir` / `parent` let two related repositories share a directory, which
    `mkdtemp` into `os.tmpdir()` could not. `makeOriginAndCheckout` takes
    `parent` / `identity` too.
  - `makeBareAndWorker({ remoteName, parent, identity, initialBranch })` — a
    bare store plus an independently-inited worker with a named remote. **Not**
    a clone: the worker starts with no history and no tracking, so its first
    push is a genuine publish into an empty store — the shape a control plane
    keeping its state in refs on a shared store needs.
  - `fixture.commit(message, files, { date, env })` for a per-commit date.
  - It builds through the `configSet` and `init` verbs rather than
    `rawChecked(["config"|"init", …])`, and no longer writes `commit.gpgsign`
    on a bare store, where nothing is ever signed.
- Call options (`timeoutMs`, `signal`, `env`) on every client method, not just
  `lsRemote` / `fetch` / `push`.
- Subpath exports: `easy-git/client` (the clients without
  `hosted-git-info`) and `easy-git/testing` (a git fixture builder).

#### Known limits

- **Exit 128 is overloaded.** For `showAtRev` and `logSubject`, git spells both "not there" and "not
  a repository" as 128, so those two verbs must declare it absent and cannot separate absence from
  breakage. The contract narrows the failure surface; it does not eliminate it. Probe with
  `hasHistory()` when the difference matters — **not** `objectExists("HEAD")`. Measured against real
  stores, `cat-file -e HEAD` exits 128 on an empty repository, 1 on a dangling HEAD ref, and 128
  with the object directory removed, so `objectExists` answers `false` for all three and folds a
  corrupt store into "nothing here yet". `resolveRef("HEAD")` separates them: 1 (→ `null`) unborn, 0
  for a dangling ref, 128 (→ throw) for a missing object store.
- **`CommandFailed.message` interpolates stderr only.** Several git commands
  write the sentence that explains the failure to **stdout** — a rejecting
  hook, `commit` on a clean tree, `apply --check`. Report `e.detail`, which is
  both trimmed streams, newline-joined, empty ones dropped.
- **`checkIgnore` is a fail-closed caller's verb, and the default door
  throws.** A guard deciding whether a path may be read or published must use
  `git.try.checkIgnore` with an explicit `!ok` branch that refuses: it must
  neither let the `CommandFailed` escape nor read it as "not ignored".
- **Adjacent verbs disagree about "outside a repository".** `topLevel()` and
  `gitCommonDir()` return `null` there; `lsFiles()`, `checkIgnore()` and a
  variadic `revParse()` throw. Both are right — "not a repository" answers
  *where is the root?* but not *which files are here?* — but a null-check on
  the first does not make the second line safe.

### [0.1.0] - 2026-08-29 (unpublished)

Version 0.1.0 has never been published. Entries below are dated by commit.

The client and its subprocess seam were written in-place inside an
application (`lib/services/git/easy.ts` and `lib/util/command.ts`) and
promoted into a standalone package on 2026-07-20.

#### Added

- **`AsyncGit`, the awaitable client.** Same surface as `Git`, promised.
  For callers that must not block — a server, or work that fans out
  concurrently (2026-08-29).
- **The backend seam.** `AsyncGit` talks to a `GitBackend`, which takes a
  `GitRequest` — a plain, serializable description of one operation — and
  returns its typed result. Deliberately not argv: a backend built on a
  pure-JavaScript git has no argv to receive, so describing the operation
  rather than the invocation is what lets one client drive either.
  `cliBackend()` is the default and runs the CLI; `partialBackend(name,
  impl)` wraps an implementation that covers some operations and rejects
  the rest with `UnsupportedRequest` rather than failing as `undefined`.
  Because a request is data it can also be logged, queued, or replayed;
  `raw` is the one request that cannot cross that line, being argv by
  definition (2026-08-29).
- **The verb table.** Every argv and every parser is defined once in
  `verbs.ts`, and both clients drive it, so the sync and async surfaces
  cannot drift apart. The suite asserts it directly: the two clients run
  side by side against a recording runner and their argv are compared
  (2026-08-29).
- **The easyGit client.** One `Git` instance binds a cwd and a runner.
  The surface is tri-modal, drawn from a ~20-verb call-site survey:
  queries return parsed values and never throw (`null` / `[]` / `false`
  on absence), mutations throw `CommandFailed` on a non-zero exit, and
  `raw()` / `rawChecked()` are the unchecked escape hatches. Includes
  `worktree list --porcelain` parsing (2026-07-19).
- **Git reference parsing.** `parseGitUrl` and `gitSshUrl` turn any git
  reference — https, ssh, scp-style, `owner/repo` shorthand,
  `github:owner/repo` — into its host, owner, and project, and build the
  scp-style SSH clone URL from it. Built on `hosted-git-info`, which
  ships no usable types; `hosted-git-info.d.ts` declares the surface used
  here and the wrapper normalizes two upstream quirks (`undefined` on no
  match, `""` for an absent committish) to `null`, matching the query
  contract (2026-08-26).

#### Changed

- **The subprocess seam moved to `command-seam` (now `@osdlc/command-seam`)**, which this
  package now depends on and re-exports. The seam is not git-specific, and
  the sync and async doors living in separate homes was an accident of
  extraction order. Callers importing `CommandRunner`, `spawnRunner`,
  `runChecked`, or `CommandFailed` from `easy-git` are
  unaffected — the re-export keeps one `CommandFailed` class end-to-end
  (2026-08-29).
- Optional fields across the public API are spelled `?: T | undefined`
  rather than `?: T`, so options built by spreading a caller's own
  optionals typecheck under `exactOptionalPropertyTypes` (2026-08-29).
- Promoted from application-internal modules into the standalone package
  `easy-git`, with no re-export shim at the old paths
  (2026-07-20).
- The package tsconfig now extends a shared base rather than standing
  alone, so its strictness matches its consumers (2026-08-23).

#### Fixed

- **`timeoutMs` was plumbed in an `exactOptionalPropertyTypes`-unsafe way**
  through the client (2026-07-19).

The subprocess-level fixes — Bun's `bun test` stdio corruption, timeouts
that never fired, a failed spawn reported as a silent exit 1 — moved with
the seam and are recorded in `@osdlc/command-seam`'s changelog.

#### Known issues

- `hosted-git-info` types are declared locally rather than taken from
  DefinitelyTyped, whose copy predates the current API.
- `cliBackend` is the only backend shipped. A pure-JavaScript backend is
  what `partialBackend` exists to make writable, but none is provided.
