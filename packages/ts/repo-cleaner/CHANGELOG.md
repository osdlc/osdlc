# @osdlc/repo-cleaner

## [Unreleased]

## [0.32.5] - 2027-01-02

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.1
  - @osdlc/typed-git@0.25.4

### Fixed

- 21d1aef: `discoverCheckouts` and `scanForCheckouts` find a checkout whose folder name starts with a dot, such as a clone of an owner's `.github` repository. Dot-named folders that are not checkouts are still not entered. A scan of a home folder now also finds clones such as `~/.oh-my-zsh`. The locator in `@osdlc/ecosystem`, a directory target of `@osdlc/repo-cleaner` and the checkout search of `@osdlc/workstation-cleaner` find them too.

## [0.32.4] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.32.3] - 2026-12-28

### Changed

- be50dd4: `clean` keeps more work that it did not see before.

  - A commit in a submodule that only a tag, another local ref, or HEAD of a worktree linked to the submodule holds counts as unpushed now, so the row is `review` with `abandon-unmerged`. Such a commit was deleted with the worktree, or with the record of one that is gone. A tag that a remote of the submodule has at the same object does not count. A sweep that fetches asks for them with `git ls-remote --tags` when only tags hold unpushed commits; without a fetch, or an answer, they count.
  - A worktree is not removed when its HEAD, or HEAD of one of its submodules, moved after the worktree was judged, also when it is back where it was. A commit made in between can be in the reflog alone, which goes with the worktree. `evidence.headReflog`, the newest entry of the HEAD reflog, is new on a worktree and on each of its submodules, and a plan records them. An entry that `git gc` expired does not stop a remove. A repository that keeps no reflogs does not show such a move. For a plan made by an older version only the moves during the run are seen.
  - With `clean --archive`, the files are compared with the archive as the last check before the remove, so a file saved during the other checks stops it.
  - A broken submodule in the main checkout no longer fails the fetch, and with it the sweep of the whole repository. The fetch does not go into submodules now, whatever `fetch.recurseSubmodules` and `submodule.recurse` say.
- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/typed-gh@0.23.0

## [0.32.2] - 2026-12-25

### Changed

- 1a1c9b6: `clean --archive` with `discard-archived` no longer deletes files, staged changes or submodule work that came into a worktree after it was archived.

  - A file saved while the size of the worktree is measured, right before the remove, stops the remove. The size is measured first now, and every check comes after it.
  - So does a change that was staged and then undone in the file, and a new file that the archive leaves out, such as `.env`.
  - So does a file, a stash, or a commit on HEAD or a local branch in a submodule, unless its risk was allowed by name. The archive holds nothing of submodules.
- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/process-table@0.2.0
  - @osdlc/typed-gh@0.22.2
  - @osdlc/typed-git@0.25.3
  - @osdlc/ux@0.2.0

### Fixed

- 9e6d414: a path, name or message that ends in an unfinished escape sequence no longer hides the rest of its line: the reason after a skipped row, the error after a failed step, the error for a clone that cannot be removed, the error or note on a repository, the rows and risks `clean -i` asks about, and the details of a repository, a duplicate checkout or a cached clone. A reason or error that itself quotes such a value can still end early, and so can a command in the preview.
- 951aa16: `clean` could delete work that it had not been able to read. Such a worktree is `blocked` now.

  - A folder in a worktree or its submodule that you may not read: `git status` leaves it out with only a warning, so the worktree was judged clean, and its remove deleted what it could. Tracked and untracked folders are tried at any depth, ignored ones at their top. The blocker is `worktree-unreadable`, or `submodule-unreadable` in a submodule.
  - A worktree that is gone, whose git dir keeps a damaged submodule git dir: that was passed over, and the prune deleted it. A lost `HEAD`, a git dir that may not be read, and a lost branch or stash whose reflog is still there now give `submodule-unreadable`. A stash whose own reflog is lost counts as one stash. A HEAD that names no commit stands for the one it was last at.
  - An untracked folder further down whose `.git` leads nowhere, and a repository in a folder whose name is not valid UTF-8: both give `nested-repository` now.
- 91cb080: One worktree that cannot be read no longer stops the sweep of its whole repository. It is `blocked`, and the other worktrees and branches are judged as usual.

  - A worktree with a broken submodule is `blocked` with `submodule-unreadable`. Before, the repository failed with "This is not a git repository", and when the submodule's `.git` was an empty directory, the sweep hung.
  - One with a damaged index, or a `.git` file that names a git dir that is gone, is `blocked` with the new blocker `worktree-unreadable`. `evidence.readError` says why, and `evidence.dirtyFiles` and `evidence.unpushedCommits` are absent.
  - So is one whose directory you may not enter. Before, it was taken for a worktree that is gone, and its record was offered for a prune.
  - So is one inside the main checkout whose `.git` is no repository. git reads the main checkout there, so it was judged by that one's files.
  - `workstation-cleaner` explains the new blocker.

### Security

- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.32.1] - 2026-12-23

### Changed

- b809abb: Three kinds of work that git does not show, or shows as something else, no longer go with a worktree without a grant for them.

  - A repository in a directory that also holds tracked files (`git init` run in a tracked folder), or in the place of a tracked file, makes the row `blocked` as `nested-repository`.
  - Files in the directory of a submodule that is not checked out make it `review` with `discard-changes`, and a repository there makes it `blocked`.
  - A worktree whose directory was missing when it was judged is refused when the directory is there again.
  - Every remove of a worktree's directory, forced or not, looks for nested repositories, hidden index flags and submodule work once more just before it runs.
- Updated dependencies:
  - @osdlc/command-seam@0.16.2
  - @osdlc/typed-git@0.25.2

## [0.32.0] - 2026-12-23

### Changed

- b9207ec: **Breaking:** a local sweep looks up pull requests. `status`, `plan` and `clean` without `--remote` or `--all` now ask the default remote's provider (`gh`, or `glab` for GitLab) about the local rows, as `--all` does, so a branch squash-merged on the forge is `delete` with "PR #N merged" and one with an open PR is `keep`. This is a network call in a default `status`, which used to make none: each host's CLI is probed once per sweep, and each checkout costs one listing. On GitHub that is three calls for a small repository (open pull requests, the newest of any state, and whether it is a fork) and one more for each further hundred pull requests; a fork's parent is listed too, and each row nothing else settled costs one call to find a pull request by its tip commit, up to 50 per repository. Nothing is fetched for it; `--fetch` is still the way to judge against fresh refs. `--provider none` turns the lookup off, and `--provider` is no longer refused without remote rows.

  Under `auto`, a sweep with no remote rows asks only a host the provider serves: github.com, gitlab.com, or a host its CLI is signed in to by name. A Bitbucket, Gitea or other remote gets no provider rather than a listing of a same-named GitHub repository, and the report says which host and how to sign in if it is a GitHub Enterprise or a GitLab server; `--provider github` names one, as for an SSH alias host. The line under the text report says what was looked up, what was not and why, once for the whole sweep, and `clean` says on stderr when nothing was. An incomplete listing carries its reason as a note for local rows too. A CLI whose `auth status` fails now reads "not signed in, or cannot reach <host>" with "check `gh auth status`" as the fix, since `gh` fails the same way offline.

  `gh` is asked about the remote's own host, so a login on another server, or a broken one there, no longer decides for github.com, and a github.com repository is never listed on another host. `ssh.github.com` and `altssh.gitlab.com` are read as github.com and gitlab.com. Every `gh` and `glab` call has a time limit, 15 seconds for the installed and signed-in checks and 60 for the rest, after which the lookup counts as failed.

  A merged pull request proves a branch landed only when it was merged in the repository the branch is judged against. With `--against upstream`, one merged into the fork's own `main` no longer counts, and one merged in the parent still does; without `--against`, one merged in the parent no longer counts for the fork's own default branch. The row says so (`other-repo`). This holds for remote rows too. When the remotes' hosts differ, `ssh -G` says which host an SSH alias stands for, so a parent on github.com is the same repository through either.

  A local sweep's plan records `provider: 'auto'`, and `sweptWith` returns it, where both said `none`. `clean`'s re-check of such a plan looks pull requests up again: a row the plan judged on a merged pull request is dropped, not deleted on git alone, when the re-check cannot look it up, and its detail names the lookup that failed, for a worktree as for a branch. A pull request that came or went between the plan and the run does not drop a branch git alone proves merged; one that is open at the run still does. The re-check probes each CLI once, not once per repository. A plan row gains an optional `restsOnPr`, `RepoInfo` an optional `notAsked`, `RemoteInfo` and a pull request an optional `repository`, and `Preview` an optional `repos`; older plans still run. `PrProvider` gains an optional `signedInTo(root, host)`, which `auto` asks for such a host.
- 815ec22: `clean --pick-review-older-than <duration>` picks every `review` local branch older than the duration (`12h`, `30d`, `6w`), as if each were named with `--pick`. A branch is as old as the later of its last commit and the newest entry in its own reflog, and one used since the plan is skipped. Risks still need `--allow`, `--spare` leaves a row out, and `--archive` archives each first. A plan now records both dates for each local branch, so the pick works with `clean --plan`; the age is measured from when `clean` runs either way. The JSON and the receipt list the rows in `pickedByAge`. In the library, `Approval.pickReviewBefore` does the same, `pickedByAge(plan, before)` lists the rows, and the resolved approval has them in an optional `aged`.

  An age pick never takes a branch whose pull requests were not checked. A row they could not be checked for is skipped until `confirm-open-pr` is allowed. A plan records whether they were checked in an optional `prsChecked`.
- a3377fa: Fixes, and corrections to the README, the help text and TSDoc.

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

## [0.31.0] - 2026-12-23

### Changed

- ea45f21: A clean worktree with a detached HEAD on the default branch, or on a branch of a fetched remote, is now `delete` once its HEAD has not moved for 7 days ("clean; detached at a commit on origin/main, and HEAD has not moved for 12 days"), not `review`. A younger one stays `review`, since `git worktree add ../x origin/main` makes one for work about to start; a detached one whose commits landed by a patch match, or all match by subject, now waits the 7 days too. `evidence.headMovedAt` gives the later of the newest time in its HEAD reflog and the time its `HEAD` file was written, and a note on the `delete` row names the ignored files that go with it. One whose HEAD no ref holds stays `review` with `abandon-unmerged`.

  A worktree with a rebase, `git am`, bisect, merge, cherry-pick or revert in progress is no longer `delete`, on a branch or detached: it is `review` with `abandon-unmerged`, and `evidence.operations` names the operation. So is a detached worktree whose HEAD reflog alone holds commits (`evidence.reflogOnlyCommits`). Both hold for a worktree whose directory is gone too. A local branch that an unfinished rebase or bisect will come back to is `keep`; it could be `delete`, since git lists it as checked out nowhere.

  A row planned as `review` no longer runs without a pick when it has become `delete` by the time the plan runs. A remove stops when a git operation was begun in the worktree since it was judged, or its detached HEAD moved; `RemovalReason` has the new codes `operation-in-progress` and `head-moved`, and workstation-cleaner explains both.
- a4188fc: A local branch or worktree finds its pull request by its own name, then by its upstream's name (`origin/feature/x` → `feature/x`, also when the remote branch is gone, and not when it is a default branch, which is where the branch was started), then by its tip commit (`gh api repos/<owner>/<name>/commits/<sha>/pulls`, or GitLab's `projects/<path>/repository/commits/<sha>/merge_requests`). `evidence.pr.foundBy` says which (`name`, `upstream`, `commit`), and a row found by upstream or commit has a note saying so, which names the head branch of a PR found by commit. Fork PRs are never used, and a fork's PRs to its parent are not found by commit. The commit lookup is made only for a row that would otherwise be `review`, `delete` only on a subject match, or kept only for an open PR of its upstream whose head is not the tip, and that a PR could settle (not a worktree with uncommitted files or submodule work, nor one whose HEAD is on the default branch already), for at most 50 commits per repository. The first commit lookup that fails, such as on a rate limit, stops the rest for that repository. A row left out by the cap or a failure says so, and the repository has a note with the reason and the count. Of several PRs that hold a commit, one merged at the tip into the branch the row is judged against comes first, then an open one whose head is the tip, then one whose head is the branch's name or its upstream's, then the most live. `PrProvider` has an optional `prsForCommit`, and `PrFoundBy` is exported.
- 3e8c804: A sweep with remote rows asks the signed-in provider for each remote's current name (`gh api repos/<owner>/<name>`, once per distinct name), so a checkout whose remote still uses a renamed repository's old name is listed as a duplicate of one that uses the new name. This is the call the PR listing already makes, so `--all` adds none; a remote whose PRs are not listed, such as the default remote under `--remote=<name>`, costs one more. `DuplicateCheckout` gains `renamedFrom`, and `RemoteInfo` gains the optional `address` and `canonical`. Checkouts are matched by host, port and whole path, ignoring case only on GitHub and GitLab hosts; before, two GitLab-style groups or two ports could be taken for one repository. An answer from another host counts only for an SSH alias that `ssh -G` maps to it (`Runners.ssh` replaces the `ssh` that is run).

  A repository's remote branches are now judged once per sweep, in the first of its checkouts by path and the first of its remotes there; the others note where they were judged, so the totals and `clean --all` count each remote branch once. The first checkout decides even when it knows less than a later one (a single-branch clone, a stale default branch, another `user.email` with `--mine`). With `--offline` each checkout still judges its own tracking refs. With `--provider none`, checkouts are matched by the remote URL.

  `clean` no longer removes a worktree whose work only a remote branch holds when the same run deletes that branch through another checkout or another remote of the same repository, unless `abandon-unmerged` is allowed. Plans gain an optional `canonical` per repository for this; older plans still load, and match remotes by URL. An SSH and an HTTP(S) remote with the same path on two hosts count as one repository here, unless either host is a public forge, since a self-hosted server can have a name for each.

  An open PR from a fork that moved to another owner is found in its parent.
- 2bd058a: Recognise rebased work whose patches changed, by commit subject. When no patch check passes, a local branch or a worktree is `delete` with `abandon-unmerged` if every commit has a commit with the same subject, author and author date on the default branch and every change the branch makes is there too: each line it adds or removes, each mode it sets, and the same symlink, submodule commit or binary file. The commits it matched must have made those line changes themselves. A partial match, or a full match whose changes are not all found there, stays `review` with a note. The result is in `evidence.subjectsLanded`; a remote branch records only the counts, and its verdict does not change. Merge commits and generic subjects (`wip`, `fixup!`, `squash!`, `Merge …`, fewer than three words) never match.
- Updated dependencies:
  - @osdlc/cli-tool@0.26.1
  - @osdlc/command-seam@0.16.1
  - @osdlc/file-lock@0.5.1
  - @osdlc/path-guard@0.3.2
  - @osdlc/process-table@0.1.1
  - @osdlc/typed-gh@0.22.1
  - @osdlc/typed-git@0.25.1
  - @osdlc/ux@0.1.2

## 0.30.0

### Minor Changes

- 04325d0: `repo-cleaner --version` names a newer published version and the command that installs it, and a run on a terminal ends with one line on stderr, at most once a day, when the installed copy is a minor version or more behind. Off under `CI`, with `OSDLC_NO_UPDATE_CHECK=1`, and with `--format json`.

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.29.1

### Patch Changes

- 176da96: GitHub pull requests are listed through `@osdlc/typed-gh`'s `prList`, which
  reads them through `gh api` and works with gh 2.4.0 and later. A report that
  names the listing command says `gh api`, not `gh pr list`. A test fake of `gh`
  must answer the `gh api` calls; `fakeGitHub` from `@osdlc/typed-gh/testing`
  does.
- Updated dependencies [176da96]
- Updated dependencies [60fdac3]
- Updated dependencies [725a2fe]
  - @osdlc/typed-gh@0.22.0

## 0.29.0

### Minor Changes

- 323f422: `status`, `plan`, `clean` and `cache` are commands of one `@osdlc/cli-tool` app ([osdlc/osdlc#1276](https://github.com/osdlc/osdlc/issues/1276)). Every flag keeps its name, value and default, and the exit codes are unchanged. The bare `repo-cleaner` still explains the phases on stderr and exits 2. What changed:
  
  - Help is generated from the flags each phase declares. `repo-cleaner --help` lists the phases with one line each, where it printed the overview. `repo-cleaner <phase> --help` lists the phase's options and no longer ends with the list of phases or the risks; the risks are in `--allow`'s line. `--help --extended` is now the same as `repo-cleaner help <phase> --all`: the same reference, then every option, the exit codes (under `exit codes:`, each in the phase's own words, with the codes 22-25 every tool shares) and examples; with `--json` or `--output json` it is the help document. `--remote` is shown as `--remote[=<name>]`.
  - New `repo-cleaner help [phase] [--all] [--json]` and `repo-cleaner schema [phase]`, which prints each phase's flags as JSON Schema.
  - A word that names no phase reads `repo-cleaner: unknown command '<word>'`, with a did-you-mean for a near miss and the usage line, where it read `"<word>" is not a phase: …`. A flag the parser refuses (`unknown option '--bogus'`), `--extended` without `--help`, and `--sizes` on `plan` or `clean` are followed by the phase's usage line, and their line starts `repo-cleaner:` rather than `repo-cleaner <phase>:`; the message keeps its words, and `--extended goes with --help` adds `: "--help --extended"`. The phases' other messages are unchanged.
  - The phases take no `--json` or `--output`, since each writes its own output; `--format` chooses its form, as before. `--json` and `--output`, in any form, are refused with exit 2.
  - `main` in `src/cli.ts` resolves to the exit code (a `Promise<number>`), and `createApp(deps)` returns the app.

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.28.0

### Minor Changes

- 4181df2: A fetch can no longer wait forever on a credential prompt. Every git call repo-cleaner makes runs with `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and, unless `SSH_ASKPASS` is already set, `SSH_ASKPASS_REQUIRE=force` with `SSH_ASKPASS=false`, so a remote that needs a credential git or ssh cannot get without asking fails at once. Each repository's fetch, and each `ls-remote`, is stopped after three minutes, or `--fetch-timeout <s>` (`fetchTimeoutMs` in the library). The repository's error names the remotes and the cause, `auth`, `timeout` or `network`, and the rest of the sweep is judged as usual.
- cfdc6ca: Name a process that blocks a worktree by its command line and the app it runs in. Each holder in `evidence.liveProcesses` and `evidence.idleShells` now carries `args`, its command line cut to 120 characters, and `app`, the macOS app or terminal it runs under (`iTerm`, `tmux`), where they can be read. The `live-process` note shows `args` in place of a name that says little by itself, such as Claude Code's version string or `node`, and adds the app: `claude --resume (pid 58265, in iTerm)`. The `live-process` refusal's `processes` carry `args` and `app` too. The default probe reads the process table through `@osdlc/process-table` once a worktree has a process in it; where it cannot, a process is named by its `lsof` name as before. A shell the table does not list now counts as busy, and a table that lists no process counts as unreadable.
- e1fbcc4: `--mine` and `--author <login|email>` (the `mine` and `authors` sweep options) keep only one's own remote branches, or those of the people named, on `status`, `plan` and `clean`. A branch is someone's when their login opened its pull request, or when its tip commit's author or committer email is theirs. `--mine` asks the provider which account it is signed in as (`gh api user`, `glab api user`, with the emails each lists) and adds `git config user.email`. Without a signed-in account it goes by email alone, and one note per sweep says so. `--author` is repeatable, and an email holds an `@`. Local rows, each remote's default branch, and a branch whose owner cannot be told (no author to compare and no email, or a tip not in the clone) are not filtered; the last carry a note. A branch is judged by author before it is classified, so the ones left out cost no landing check. The remote branches left out are counted in `othersLeftOut` and in the reports ("2 remote branches by others not shown."). The sweep's options and a plan record `mine` and `authors`, and a plan holds only the rows kept, so `clean` deletes nothing else. Either flag without remote rows is refused. The pull request evidence now carries the author's login (`pr.author`), and a provider may implement `whoami`.
- 6a1d1a5: A worktree's submodule whose directory is missing (` D <path>` in `git status`, with the index still at HEAD's commit) is no longer a dirty file, at any depth. `evidence.missingSubmodules` lists it, a note says it is not checked out, the remove is forced, and an archive snapshot keeps the submodule as HEAD has it. Any other change to a gitlink is dirty as before.
- c1fef6e: A worktree whose branch has an open PR is `keep` even when it has dirty files or commits ahead, where before one stray file made it `review`. Its reason says what it holds (`open PR #7; holds 1 dirty file`), and `status` shows such a row without `--all-rows`. Its risks are unchanged, so `clean` still removes it only when it is picked and `confirm-open-pr`, `discard-changes` and `abandon-unmerged` are allowed as they apply. A blocker still makes it `blocked`. A worktree that holds work, kept or under review, now has notes that name its dirty files and the commits not yet landed. A renamed file is named by its new path, and a path git quotes is unquoted.
- 4181df2: **Breaking:** where stderr is not a terminal (a file, CI, an agent), progress is now written to it as plain lines, one as the sweep starts each repository and each step in it, so a long silence points at one repository. Before, nothing was written there. A caller that merges stderr into stdout (`2>&1 | jq`), or treats any stderr as a failure, should pass `--no-progress`, which still writes none.

### Patch Changes

- fa664d1: A local branch's `uniqueCommits` is counted against the ref the row is judged against (`landedAgainst`, such as `origin/main`), not the local default branch. A clone with `origin/main` and no local `main` is swept instead of failing as a whole repository, and a stale local `main` no longer inflates the count. When that ref is missing (a remote never fetched), the count is made against the local default branch, as before, and the row says so: `evidence.uniqueCommitsAgainst` names that branch, and a note says the count may be off. With neither ref, `uniqueCommits` is null, as on remote branch rows, and the row is still judged.

## 0.27.2

### Patch Changes

- 0e9386e: More of repo-cleaner's git commands go through typed `@osdlc/typed-git` calls: the mirror cache's `clone --no-checkout`, the lock a prune step takes on the worktrees it must keep, the common directory a prune dry run is read against, and the reflog reads that count a submodule's stashes and tell a worked-on branch from a fresh one. So do the prune dry run, through `worktreePrune({ dryRun: true, strict: true })`, and the count of unpushed commits, through `revListCount` with `--branches` as a ref set. What they report is unchanged. The dry run reads git's `Removing worktrees/…` lines from stdout as well as stderr, since git 2.34 prints them on stdout and 2.35 and later on stderr; any other non-blank line on either stream refuses the prune as a line not understood (`prune-unreadable`), and `PruneListUnreadable` names the first such line as typed-git's failure reports it.
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0
  - @osdlc/typed-gh@0.21.1

## 0.27.1

### Patch Changes

- Updated dependencies [9e23391]
  - @osdlc/typed-gh@0.21.0

## 0.27.0

### Minor Changes

- 650aea7: `removeCandidate` takes `inRun`, the repository's other worktrees in the caller's run. A `git worktree prune` for the candidate keeps their records: each one the prune would drop is locked for it and unlocked after, so each goes only by its own removal. What the prune would drop is read from git itself (`git worktree prune --dry-run --verbose`, with `LC_ALL=C`, both streams), after the locks are taken, so a record `git worktree list` does not show, one whose `gitdir` file is missing, counts too. A prune that would drop any record outside `inRun` is refused with `prune-drops-others`; this also fixes a prune of a single worktree that could drop such a record. If that dry run does not list the candidate itself, or prints a line that cannot be read, the prune is refused with the new code `prune-unreadable`. A worktree no longer registered completes as gone.
  
  The lock's reason names this process with a token, its pid and the time: only a lock that is still exactly as taken is taken off, a lock this process could not take off reads as stale to its next clean, and one a crashed process left reads as stale to a later process. `prunableWorktrees` is exported; it throws `PruneListUnreadable`, also exported, on a line it cannot read. A candidate an archive left out keeps its own reason code (such as `needs-allow`) rather than `not-archived`.
- 26093d7: `removeCandidate` says why it did not complete as a code as well as text: `CandidateRemoval.reason`
  is a `RemovalReason`, such as `{ code: 'prune-drops-others', others }` for a prune that would also
  drop other prunable worktrees, `{ code: 'live-process', path, processes }` or
  `{ code: 'needs-allow', missing }`, and `null` when it completed. `error` keeps the same text as
  before. `REMOVAL_CODES` lists every code.

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0
  - @osdlc/typed-gh@0.20.2

## 0.26.4

### Patch Changes

- Updated dependencies [8614b27]
  - @osdlc/file-lock@0.5.0

## 0.26.3

### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.26.2

### Patch Changes

- Updated dependencies [f65f8b3]
- Updated dependencies [9c11a22]
- Updated dependencies [cb29609]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/cli-tool@0.23.0
  - @osdlc/command-seam@0.16.0
  - @osdlc/file-lock@0.4.1
  - @osdlc/typed-git@0.23.0
  - @osdlc/typed-gh@0.20.1

## 0.26.1

### Patch Changes

- f101563: workstation-cleaner explains its held, refused, skipped and failed states. Each plugin has a `legend` of its codes (title, what it means, what to do with the exact flag), and the core keeps an explanation on objections, held rows (`heldBecause`), detect notes, dropped rows and receipt steps (`ExplainedError`). `report` and `serve` fold each one under its row and end with a "What these mean" card. What a row tells you to type is checked against the plan: an `--allow` covers every row with that code, so a step given for one row adds a `--spare` for each other row it would run, or points to `clean -i`, and a step that would not run its row is left out. Every id, path and branch name in a step is shell-quoted (`shellQuote`), so a name such as `topic$(id>PWNED)` cannot run as a command when pasted. On macOS and Linux a word with a backslash is quoted too, since a POSIX shell drops a bare one. `legendEntry` and `shellQuote` are exported from `/plugin`.
  
  The terminal text is unchanged, except:
  
  - `clean -i` allows a protest only for the row it asked about (a yes no longer allows the same code on every ticked row). A ticked row left out because of a no is listed as `not-allowed`, in the preview and the receipt.
  - `clean --plan <file> -i` asks about the protests as they are now, not as the saved plan saw them.
  - A yes in `clean -i` covers only its row at delete time too: a row that gains the code while the delete prompt waits is dropped as `not-allowed` (`CleanOptions.grantedFor`).
  - A failure that runs over several lines stays indented under its row in the receipt.
  - The hints for a plugin left out for the home, or disabled, say that `--plugin` runs only the plugins it names, and name `plugins.<name>.outsideHome: true` first.
  - A `needs --pick <id>` hint quotes an id that needs it.
  
  repo-cleaner keeps each row's advice notes on its candidates, no longer suggests `git branch <name> 000…` for a gone worktree whose commit is not known, and its README describes the untracked-files fix the right way round.

## 0.26.0

### Minor Changes

- f75dee2: A worktree whose commits ahead could not be counted, because the base does not resolve (a remote never fetched, say) or its HEAD does not (its branch deleted), is no longer read as having none. `evidence.aheadUnknown` is set, the row carries `abandon-unmerged` and is held for review, and its reason names what did not resolve, such as `commits ahead of origin/main not known: origin/main does not resolve`.
- b120464: A worktree whose directory is gone, and whose HEAD no local branch, tag or remote-tracking branch holds (a detached worktree with its own commits, or one whose branch was deleted), is no longer pruned by default. Its prune would leave those commits unreachable, so the row is `review` with `abandon-unmerged`, and `evidence.headOnRef` says what was found; a HEAD git cannot place is held the same way. A gone worktree on a branch that still exists, or at a commit a ref holds, is pruned as before.

### Patch Changes

- 93e864e: The reason of a worktree that holds work leaves out counts of zero and says one and many properly: `1 commit ahead of origin/main` instead of `0 dirty file(s), 1 commit(s) ahead of origin/main`. Submodules with unpushed work read the same way: `submodule sub (1 stash) holds work no remote has`, `unpushed work in submodules a (…), b (…)`.
- Updated dependencies [3b7fc6b]
  - @osdlc/typed-git@0.22.1

## 0.25.0

### Minor Changes

- 3f34046: Export `startMs`, which reads a process start time as `ps -o lstart` prints it, and `PS_LSTART_ENV`, the environment to run that `ps` under.
- 8be1132: `archiveCandidates` pushes one archive of a repository's candidates, and `removeCandidate` takes its answer as `archived` in place of pushing an archive per candidate. A worktree that changes after an archive that had nothing to hold is no longer removed. `mayContribute` no longer counts a worktree whose directory is gone, so `run --archive` does not refuse one for a repository with no remote.

### Patch Changes

- 28799e2: `holders` works out a process's working folders once per process, not once per root it is checked against.
- ac231ce: `defaultProcessProbe().holders(path)` now counts a process whose working directory was removed, which Linux's `lsof` lists as `<path> (deleted)`, as working in `path` while nothing is at `path` again.
- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0

## 0.24.1

### Patch Changes

- Updated dependencies [93bba46]
- Updated dependencies [ebdb5ad]
  - @osdlc/typed-gh@0.20.0
  - @osdlc/typed-git@0.22.0

## 0.24.0

### Minor Changes

- 767c641: Add `--max-depth <n>`, and `maxDepth` on `sweep` and `resolveEntries`: how many levels below a directory target a checkout may sit and still be found. The default stays 3, now exported as `DEFAULT_MAX_DEPTH`. A value that is not a whole number, 1 or more, is refused, and a search that stops at the limit says `--max-depth` looks deeper.

## 0.23.2

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0
  - @osdlc/typed-gh@0.19.2

## 0.23.1

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0
  - @osdlc/typed-gh@0.19.1

## 0.23.0

### Minor Changes

- 32263e3: Add `candidatesOf` and `removeCandidate`, which hand a sweep's rows to a host as plain data and delete one of them with `run`'s checks, verification and archive-first. Export `fingerprint`, `sameFingerprint`, `PlanSchema`, `writeJsonAtomic` and `busyHolders`, and `isGlob` and `globRegExp`, the glob matching `--spare` uses, so a host spares rows the same way.

## 0.22.0

### Minor Changes

- 0ce8abc: - A worktree lock's owner is checked with `@osdlc/file-lock`'s `sameProcess`. A lock may now record file-lock's `processIdentity` (on Linux, boot id and start ticks, which no clock change or time zone moves). A recorded start later than the process's real start, such as when the owner took the lock, still names the owner; before, a live owner's lock could read as stale.
  - A sweep that fetches several remotes fetches them in one parallel `git fetch --multiple`, and reads their default branches in one call.
  - Breaking, for library users: `RepoInfo.remotes` lists every remote the sweep touches (the default remote, the judged ones with `judged: true`, and the `against` remote), `RepoInfo.against` is the remote's name, and `RepoInfo.fetched` is gone (use `fetchedRemotes`). `judgedRemotes`, `landedFor`, `refOf` and the `RemoteInfo` and `LandedAgainst` types are exported.
  - The two tests that make a receipt unsavable skip when run as root, which can always write it.
- 976bbee: The command line by phase and scope ([D-4CE9](packages/ts/repo-cleaner/docs/planning/decisions/D-4CE9-the-cli-by-use-case.md)). Breaking; nothing is kept for compatibility.
  
  - Nothing runs until a phase is named: `status` (the old report), `plan`, `clean`, `cache`. The bare command explains them and exits 2.
  - Scope: `--local` (the default), `--remote` (the default remote's branches), `--remote=<name>` (repeatable, `*` for every remote), `--all`, and `--worktrees` or `--branches`. `--only` is gone; the old `--remote` is `--all`; the report's `--all` is `--all-rows`. `--remote upstream` with a space is refused with the fix.
  - Several remotes: each is fetched, and its branches judged against its own default branch. `--against <remote>` judges every row against one remote's default branch, as a fork against its parent. The default remote is `origin`, else the remote the default branch tracks, else the only remote.
  - A fork's pull requests are read from its parent, so its branches no longer all need `confirm-open-pr`.
  - `--fetch` fetches the default remote for local rows.
  - `--pick` adds a row to the run instead of narrowing it; the library's `select` names rows exactly. `--spare` takes a glob, and a bare name spares that branch everywhere.
  - `clean -i` chooses rows from a checklist and asks for each ticked row's risks.
  - Library: `SweepOptions.remote` is `remotes`; `RepoInfo` gains `remotes`, `against` and `fetchedRemotes`; every judged row records `evidence.landedAgainst`, part of its fingerprint, which replaces a branch's `compareAgainst`. Plans are version 3.
- 9c0f5ae: A clean worktree whose HEAD is on a branch of the fetched remote is now `delete`, whatever its PR state short of an open PR, once its branch shows a sign of use. Nothing is lost: the remote holds the commits. The row carries no `abandon-unmerged`, and `evidence.recoverableFrom` names the remote branches (it is part of the plan fingerprint). A run that also deletes every one of those remote branches drops the worktree unless `abandon-unmerged` is allowed. A sweep that did not fetch keeps its verdict and notes that `--remote` would check.
- c8356f7: `repo-cleaner status --sizes` (`sizes` in the library's sweep options) reads each on-disk worktree's size with `du -sk` into `evidence.sizeBytes` (`null` when `du` fails or times out), lists rows largest first within each verdict, and reports `reclaimableBytes` for the `delete` and `review` rows in the totals line and in JSON. `--sizes` is a `status` flag: `plan` and `clean` refuse it (exit 2). Sizes are not part of a plan fingerprint.
  
  `clean` reports the disk space it freed, with no flag: each worktree a `remove-worktree` step removes is measured with `du` just before, into the step's new optional `freedBytes` in the receipt (`null` when the measurement failed or timed out; set only once the removal succeeded). The run summary adds `freed: 4.2 GB (2 worktrees)`, or `freed: at least 4.2 GB (2 worktrees, 1 not measured)`, and `RunSummary` (the JSON `summary`) gains `freedBytes` and `unmeasured`. A dry run measures nothing. `RunOptions.sizeTimeoutMs` caps each measurement.
  
  New exports: `sizeOf`, `formatBytes`. `repo-cleaner cache` now reports disk usage through `sizeOf` rather than apparent size.
- 1db132e: `clean`: a failed step no longer ends the run. It skips only the steps that depend on it and the rest go on: a failed unlock skips that row's remove, a failed worktree removal skips the delete of the branch it held and a repository-wide prune, and a failed local branch delete skips the same branch's remote delete. Nothing in another repository is skipped. A failed spared-tip check still stops the run. A skipped step has the new receipt result `skipped` and names the failed step in `error`, so the receipt version is now 3. The summary counts steps run, failed and skipped, `RunSummary` gains `ran` and `skipped`, and the exit code is still `11` when any step failed.

### Patch Changes

- 2fd3d61: The GitHub provider lists the swept remote's own repository (`gh pr list --repo <host>/<project>`) instead of the one `gh` prefers, so a fork's branches are no longer judged against the upstream's PRs. It reads every open PR (up to 1000) apart from the newest 300 of any state, and both providers now report a listing that stopped short, or one for a fork whose PRs to its parent were not checked, as incomplete: the sweep adds a note and a remote branch with no known PR needs `confirm-open-pr`.
- cbb1040: The default process probe runs `ps` under `TZ=UTC` and `LC_ALL=C` and reads `lstart` as UTC, so the repeated hour of a DST fall-back and a non-English locale can no longer make a live lock owner look gone. A pid that `process.kill(pid, 0)` reports as gone is answered without spawning `ps`. A new `pidExists` option on `defaultProcessProbe` overrides that check.
- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
- Updated dependencies [6d37030]
- Updated dependencies [f8b19a9]
- Updated dependencies [976bbee]
- Updated dependencies [2fd3d61]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/cli-tool@0.21.0
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-gh@0.19.0
  - @osdlc/typed-git@0.19.0

## 0.21.0

### Minor Changes

- b0ff1b3: `clean --archive` (and the `archive` option of `check` and `run`) pushes the work a run would lose to an archive branch on the repository's remote, checks with `ls-remote` that it is there, and only then deletes. A new risk, `discard-archived`, takes the place of `abandon-unmerged` and `discard-changes` on a row whose work the archive holds; a file the snapshot leaves out (secret-shaped, `--archive-exclude`, over 10 MiB) keeps `discard-changes`, and a worktree's submodule work keeps both. A worktree's uncommitted files are snapshotted in a temporary index, so its own index and files are not touched. The receipt gains an `archive` step that records the ref, the sha and what each parent holds. Without `--archive`, `clean` behaves as before. Needs `@osdlc/typed-git` with `readTree` and `writeTree`.

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0
  - @osdlc/typed-gh@0.18.2

## 0.20.6

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.20.5

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0
  - @osdlc/typed-gh@0.18.1

## 0.20.4

### Patch Changes

- Updated dependencies [55b4303]
- Updated dependencies [621069f]
- Updated dependencies [cde222c]
  - @osdlc/cli-tool@0.19.0
  - @osdlc/typed-gh@0.18.0
  - @osdlc/typed-git@0.16.0

## 0.20.3

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0
  - @osdlc/typed-gh@0.17.2

## 0.20.2

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0
  - @osdlc/cli-tool@0.18.2
  - @osdlc/typed-gh@0.17.1

## 0.20.1

### Patch Changes

- Updated dependencies [0703abd]
- Updated dependencies [61b12ce]
  - @osdlc/cli-tool@0.18.0
  - @osdlc/typed-gh@0.17.0

## 0.20.0

### Minor Changes

- 9171850: Run with no target from a subdirectory of a checkout, `repo-cleaner` now sweeps that checkout instead of finding nothing and exiting 10. It widens only when the search below finds no checkout and the checkout around tracks files in the directory, so `~/Developer` under a home directory kept in git still sweeps the checkouts below it. A subdirectory named as a target is read as written, as before.

## 0.19.1

### Patch Changes

- bfac1ae: The note that suggests `--provider none` now names what the provider lists ("if this remote has no PRs", or "no merge requests" for GitLab) instead of "if this remote has no forge", and the README drops "forge" the same way.

## 0.19.0

### Minor Changes

- b1c3209: A lookup that fails now costs its evidence, not the repository. See "When a lookup fails" in the README.
  
  - A pull request listing that fails, such as `gh pr list` for a repository the account cannot see, no longer turns the repository into an error with no rows. Its rows are judged on git evidence, `RepoInfo.provider.listError` says why, and the repository carries a note.
  - While open pull requests cannot be checked (the listing failed, or `gh`/`glab` is missing or signed out), deleting a remote branch with no known PR needs `confirm-open-pr`, since deleting an open PR's head branch closes it. `--provider none` asks nothing and gates nothing.
  - `--offline` reads remote branches from the remote-tracking refs on disk, as documented, instead of calling `git ls-remote`. After a fetch, an `ls-remote` that fails falls back to those refs. A failed fetch still fails the repository.
  - `clean`'s re-check, and its preview, read the remote's tips with `ls-remote`, so an offline plan's stale tracking refs never decide a delete: a branch the remote already deleted, or pushed past, is skipped, and a spared one refuses the run. If that `ls-remote` fails, the run is refused before anything runs. A branch deleted between the re-check and the push is reported gone, not a failure (`Step.gone`, `RunSummary.gone`).
  - `--provider auto` asks no provider for a remote that names no host, such as a local path, which can have no pull requests.
  - New in the library: `RepoSweep.notes`, `Preview.notes`, `RunOptions.onNotes` and the `RepoNote` type. A `PrProvider` reports a failure by returning null or by throwing.

## 0.18.0

### Minor Changes

- 25ccd9e: **Breaking:** a new command line and library, with no aliases for the old names, and worktrees with submodules can now be cleaned up.
  
  Command line. `repo-cleaner [target...]` is the report (`status` is gone; a directory named `status` is now a target). `apply` is `clean`. `summary` and `--commands` are `--format summary` and `--format commands`; `--output json` is `--format json`; the report's `--keep` is `--all`. `--row` is `--pick`, and `--keep` is `--spare`, which now takes a row of any kind (a spared remote branch is still tip-checked, and sparing a worktree spares its branch). `--remotes` is `--remote`, `--no-fetch` is `--offline`, `--measure-remote` is `--against`, and `--remote-url <url>` is a remote URL given as a target (a local bare repository as `file:///…`). `--repo-root` is gone: sweep or plan only the repository a row is in. `--only` takes `worktree`, `branch`, `remote`. Rows are named `worktree:<path>`, `branch:<name>`, `remote:<remote>/<name>`, or by a bare name when only one row has it. Verdicts are `delete`, `review`, `keep` and the new `blocked` (shown as `review` before). Every command takes `--help --extended` for the full reference. Combinations that contradict themselves, or with an option that would have no effect (`--yes --dry-run`, `--offline` or `--provider` without `--remote`, the same row picked and spared, and the rest in the README's "Refused combinations"), are refused with exit 2 before anything is deleted, most of them before anything is swept.
  
  Library. The exports are `sweep(targets, opts)`, `plan(sweep)`, `check(plan, { pick, spare, allow })`, `run(preview)`, `inspectWorktree(path)`, `readPlan`, `writePlan`, `render`, `defaultProcessProbe`, `providers` and `RepoCleanerError` (with a `code`), and their types. `sweepRepo`, `sweepRepos`, `applyPlan`, `planRepo`, `holdFreedBranches`, the gather and classify functions, the command builders and the other helpers are no longer exported. A row is a `WorktreeRow`, `BranchRow` or `RemoteRow` with `verdict`, `action` (null when it can never be deleted), `why`, `risks`, `blockers`, `commands`, `notes`, and typed camelCase `evidence` in place of the `facts` bag. `annotate` is a `sweep`, `check` and `run` option, and the sweep holds a held-back worktree's branch itself. Plans are version 2 and receipts version 2, both camelCase; a version 1 plan is refused.
  
  Submodules. Plain `git worktree remove` refuses any worktree with a checked-out submodule, or with a submodule git dir a `git submodule deinit` left behind, so the old `apply` failed on every such worktree. The sweep now reads each submodule, nested ones included, and each left-over submodule git dir. A worktree whose submodules are clean and pushed is `delete`, with a `git worktree remove --force` command (`evidence.forcedForSubmodules`), and just before that remove `clean` checks the worktree's own files and every submodule again, since `--force` skips git's own check. A linked worktree's submodules keep their history in the worktree's own git dir, so a submodule's commits and stashes that no remote has carry `abandon-unmerged`, and its modified files carry `discard-changes`: one `--allow` on the worktree row covers its submodules. A submodule that cannot be read is the new `submodule-unreadable` blocker. A worktree whose directory is gone is now removed by its own record (`git worktree remove <path>`) rather than by a repository-wide `git worktree prune`; one whose directory is left without its `.git` still needs that prune, so it runs last and only while every other gone worktree the prune would drop goes in the same run (otherwise it is dropped as `blocked`). A run no longer ends with a repository-wide prune, so it never drops the record of a gone worktree it did not select, a spared one included. Submodule state is part of the plan fingerprint.

### Patch Changes

- Updated dependencies [25ccd9e]
  - @osdlc/typed-git@0.13.0
  - @osdlc/typed-gh@0.16.1

## 0.17.2

### Patch Changes

- Updated dependencies [25c1c72]
- Updated dependencies [51efdb6]
  - @osdlc/cli-tool@0.17.0
  - @osdlc/typed-gh@0.16.0

## 0.17.1

### Patch Changes

- Updated dependencies [4f764b7]
  - @osdlc/typed-gh@0.15.0

## 0.17.0

### Minor Changes

- b036603: `holdFreedBranches(items)` keeps a branch freed for its worktree's removal when that worktree no longer goes, such as when a host's `annotate` holds the worktree back. `applyPlan` runs it after `annotate`. A host should run it on its own annotated rows too, so the counts and the plan match what `apply` will do.

## 0.16.0

### Minor Changes

- db33c17: **Breaking (CLI):** `--remote <name>` is now `--measure-remote <name>`, so it is no longer one letter away from `--remotes`. Typing `--remote` when you meant `--remotes` used to fail with "argument missing". `--no-gh` is gone; use `--provider none`, which does the same. The help no longer says the tool asks `gh`, since the provider can be GitLab.

## 0.15.0

### Minor Changes

- cbb7007: A full sweep no longer holds back the branch of a worktree it can remove. When a worktree is `safe-to-delete`, its branch is judged on its own and can be deleted in the same run: `apply` removes the worktree, then deletes the branch. Before, the branch stayed `keep` ("checked out in a worktree") until the next run. The branch row records the worktree in `facts.worktree`, and `apply` skips the branch as `not-deletable` unless the same run removes that worktree. This also fixes `--branch`, which could plan a branch delete while skipping its worktree; that delete then failed with "refused: checked out".
- 41439a6: `repo-cleaner cache` lists the clones `--remote-url` keeps, with their URL and size, and `cache remove <url>` or `cache remove --all` removes them, a clone left by a stopped run included. A checkout directory named `cache` is now swept as `./cache`. `apply`'s question no longer takes its answer from keys typed while the sweep ran (through `@osdlc/cli-tool`'s `askYesNo`). The README's install section covers a global install that the shell cannot find, fish with a Node version manager included.

### Patch Changes

- Updated dependencies [41439a6]
  - @osdlc/cli-tool@0.16.0

## 0.14.2

### Patch Changes

- 5cba918: `apply` says `skipped`, not `dropped`, for rows it leaves alone, matching the `skip` label on each row: `skipped 12, not deleted: 8 needs-review (name with --row), 4 not-authorized (--allow abandon-unmerged)`. The counts name how to include each kind. The closing prune step reads `prune   worktree records`, with the repository on the progress board, instead of a bare `prune`. The JSON receipt and summary keep their `dropped` field.

## 0.14.1

### Patch Changes

- Updated dependencies [a3ef86d]
  - @osdlc/cli-tool@0.15.0

## 0.14.0

### Minor Changes

- cde983c: Pull request evidence now comes from a provider, and GitLab is one (prototype). `--provider auto|github|gitlab|none` on every sweeping command picks it; `auto`, the default, reads the remote's host, so a `gitlab` host asks `glab` for merge requests and any other host asks `gh` as before. `--no-gh` is `--provider none`. A plan records the choice for `apply`'s re-check. **Breaking (library):** `RepoInfo.provider` says which provider was asked and what its probe found, and replaces `hasGh` and `ghAuthenticated`. The `noGh` sweep and plan option is now `noProvider`. `fetchPrs` takes a provider (`githubProvider(gh)` for the old `Gh` form), and its third argument is an exact branch, not a prefix. The plan file keeps its `no_gh` field. Not yet done: Gitea, Forgejo, Bitbucket, a host-to-provider config, GitLab squash metadata, and GitLab installed under a sub-path. Without `--remotes` no provider is asked.

## 0.13.0

### Minor Changes

- 3005587: A clean worktree merged into the default branch by ancestry alone is now `safe-to-delete` when its branch shows it was worked on: its reflog records a commit, cherry-pick, `am`, or a merge or pull that made a merge commit, or it tracks a branch on a remote other than the default branch. The sign is in the new `facts.branch_used` (`commits`, `upstream` or `null`). A worktree that looks freshly made from the default branch stays `needs-investigation`, as before. (#582)
  
  A plan now records, per repository, whether its sweep fetched (`fetch`, default `false` for older plans), and `applyPlan` fetches before its re-check when it did, so the re-check judges against the same current default branch. `ApplyOptions.fetch` overrides it. A failed fetch fails the run before any step. (#584)
  
  New `ApplyOptions.keep` and `apply --keep remote_branch:<remote>/<branch>`: keep a remote branch while its other rows are applied, and refuse the run if its tip moved. The re-check throws the new `ApplyRefused` when a kept branch is gone or moved since the plan, and a `verify-remote` step, run before any delete, checks the tip again with `ls-remote`. Only the tip is compared, so PR facts that changed do not refuse it, and another clone of the same remote drops its row for the kept branch with the new reason `kept`. The receipt's step `action` gains `verify-remote`, and `dropped[].reason` gains `kept`. (#583)

### Patch Changes

- 9948d90: In a project that has this tool in its `node_modules`, the global command now runs the project's copy, unless a `dev link` or `<NAME>_HOME` checkout is set. Set `<NAME>_PROJECT=0` to keep the global copy.
- 79407f5: Depend on `zod` `^4.6.6` instead of exactly `4.4.3`. 4.4.3 is covered by GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating an oversized constrained collection; fixed in 4.6.6), and the exact pin made a consumer that already had a fixed `zod` install a second, vulnerable copy.
- Updated dependencies [9948d90]
  - @osdlc/cli-tool@0.14.0

## 0.12.0

### Minor Changes

- 8c832df: **Breaking:** a sweep is local and offline by default. Every sweeping command now reads worktrees and local branches only, fetches nothing and never calls `gh`, which is much faster. `--remotes` (or `--only remotes`, or `--remote-url`) turns on all three: the fetch, the `gh` pull-request lookup and remote branches. `--no-fetch` and `--no-gh` still turn one off again. A local text report ends with a line saying what it left out. A plan written from a local sweep records `no_gh`, so `apply` does not call `gh` either. `--branch` follows the same rule: its remote branch is included only with `--remotes`.
  
  `apply` re-checks only the categories its selected rows are in, so applying local rows from a plan no longer compares every remote branch again.
  
  On a terminal, the report, the counts and the apply preview are colored: red for delete, blue for prune, yellow for review and skipped rows, green for keep. `NO_COLOR` turns it off; a pipe or file gets none unless `FORCE_COLOR` asks for it. The preview shown before `Delete N items?` now lists, per repository, each row to delete or prune with its command beneath, each skipped row with its reason, and the counts, with terminal controls stripped from paths, names and commands.
  
  On a terminal, a long sweep step draws a progress bar on the status line. `apply` draws its steps as a vertical list redrawn in place: each row has its own bar, empty while waiting, half full while running, full with `✓` or `✗` when done, plus a bar for the whole run; a list taller than the terminal keeps the running step in view, and a failed step's error follows in full. It does not list the steps again under the counts. `ApplyOptions.onStart` (the planned steps, updated in place as they run) and `ApplyOptions.onStepDone` (each step after it finishes) are new.

## 0.11.0

### Minor Changes

- 14d4351: A worktree row whose directory is gone, or is no longer a checkout, now reads `prune` instead of `delete` in the report, and `summary` counts those rows in a `prune` column (and a `prune` count in each JSON bucket, a part of `safe-to-delete`). The row's `action` is `prune`.
  
  New `--remote-url <url>` on every sweeping command: sweep a remote's branches with no checkout of your own. The URL is cloned once (`--no-checkout`) under the cache directory and reused; deletes are pushed from that clone, so a plan written with `--remote-url` can be applied later from anywhere.

### Patch Changes

- Updated dependencies [14d4351]
- Updated dependencies [dd2265e]
  - @osdlc/cli-tool@0.13.0

## 0.10.1

### Patch Changes

- cde11b5: `apply` fixes:
  
  - The run a confirmation approves keeps the safe-to-delete guard: a row that turned into a review row between the preview and the yes is dropped as `needs-review`, not run.
  - Two clones of one remote no longer delete its branches twice. The second row is dropped as the new reason `duplicate`, naming the clone that deletes it; before, the second push was rejected and the run stopped with exit 11. Remotes are compared by the push URLs git uses (`url.*.insteadOf` applied), a network URL in any form (`git@host:o/r`, `ssh://`, `https://`) as `host/path`, and a local path as written.
  - A swept `apply` re-checks once before asking, from the sweep it just ran, instead of sweeping again; the run that deletes still sweeps afresh.
  - A run that deletes without a receipt file says so on stderr.
  - Every run ends with a summary: `deleted: 1 worktree, 3 local branches, 2 remote branches`, the dropped rows by reason, and how many rows a failed run did not reach. A preview says `would delete:`. `--output json` adds a `summary` object.
  - The prompt's `Delete N items?` counts rows, not steps: a stale-locked worktree is one item, not two.
  - `--repo-root` naming no repository in the plan exits 1 instead of reporting nothing to delete.
  - An empty plan's JSON receipt says `complete`, not `dry-run`, unless the run was `--dry-run`.
  
  Library: `ApplyOptions.safeOnly` and `ApplyOptions.swept`, the `duplicate` drop reason, `RECEIPT_VERSION`, and `summarizeReceipt`, `renderApplySummary` and `ApplySummary`.

## 0.10.0

### Minor Changes

- 6e4284b: **Breaking:** repo-cleaner no longer reads a config file. It sweeps the repository you are in, or the paths you pass, which can be directories holding checkouts. `--all` and `--config` are removed: pass the directories instead (`repo-cleaner ~/Developer ~/work`), or keep them in a shell alias. Removed from the library: `CONFIG_ENV`, `DEFAULT_CONFIG`, `RepoCleanerConfigSchema`, `TOOL`, `clearConfigCache`, `configPath`, `configuredRepos`, `loadConfig` and `RepoCleanerConfig`. `REPO_CLEANER_MACHINE_CONFIG` is no longer read. The package no longer depends on `@osdlc/config-layers`.
- 6e4284b: A status line on stderr while a run works: which repository (`[2/5]` in a run of several), and which step — reading the repository, fetching, listing pull requests (gh), checking worktrees, local or remote branches with a count (`37/427`) — and, in `apply`, the re-check and each delete step. It is drawn only when stderr is a terminal, erased before any other output, and turned off with `--no-progress`.
  
  Library: `SweepOptions.onProgress` receives a `SweepProgress` before each step and each item; `ApplyOptions.onSweepProgress` and `onStep` do the same for `applyPlan`.
- 6e4284b: New `repo-cleaner summary`: a table per repository counting local branches, worktrees and remote branches, with how many are merged into the default branch and how many the sweep would delete, review or keep. `--output json` gives the counts without the rows.
  
  Each row now records `facts.merged`: true when its work is on the default branch by ancestry, an exact-head merged PR or a patch match. A branch checked out in a worktree, or at HEAD, is judged by ancestry or PR alone. The default branch and the primary or current worktree carry none. `SummaryBucket` gains `merged`, so the JSON report's `summary` counts it too.
- 6e4284b: **Breaking:** the CLI is three commands over one set of sweep options, and `apply` asks before it deletes.
  
  - `repo-cleaner [status]` is the report, as before.
  - `repo-cleaner plan` writes the plan to stdout, or to a file with `-o <file>`. It replaces `--write-plan` and `--plan-out`. Plans no longer go to a hidden directory by default.
  - `repo-cleaner apply` sweeps and plans in memory, or reads `--plan <file>` (`-` reads stdin). With no `--row` it applies every row the re-check judges `safe-to-delete`, and drops a row to review with the new reason `needs-review`; name a review row with `--row` to apply it. It re-checks each row, prints the steps and asks `Delete N items? [y/N]`. `--yes` (`-y`) skips the question. With no terminal and no `--yes` it refuses with exit 2. `--plan -` needs `--yes` or `--dry-run`. On yes it runs only the steps it showed.
  - `--only worktrees,branches,remotes` replaces `--scope local-branches,worktrees,remote-branches`, and works on every command.
  - `--allow <risk>[=<category>:<id>]` replaces `--authorize`.
  - Receipts go beside a `--plan` file as `<plan>.receipt-<timestamp>.json`, or to `--receipt <file>`. `--receipt-dir` and the default receipts directory are removed. A run that swept, or read stdin, writes a receipt only with `--receipt`.
  
  Library: `applyPlan` with an empty row list selects every row of the plan and drops each one not judged `safe-to-delete` (`needs-review`), and `receiptPath` may be `null` to write no receipt. New `parsePlan(text, source)`. `stampedPath` is removed; use `fileStamp`.

### Patch Changes

- 6e4284b: A registered worktree whose directory still exists but whose `.git` is gone (git lists it as prunable) no longer makes the whole repository unreadable with `git status: This is not a git repository`. It is a `safe-to-delete` row whose command is `git worktree prune`, which drops the registration and leaves the directory; `facts.directory_left` is true.
- 6e4284b: `apply` fixes: a branch name two repositories share applies in both instead of failing as ambiguous; a repository the sweep could not read (such as a failed fetch) is named on stderr and exits 1 instead of reading as "nothing to delete", and `plan` does the same; the receipt file records the rows the preview dropped; a worktree's fingerprint includes `on_disk`, so a prune row whose directory came back is dropped rather than removed. The status line strips terminal controls from paths and fits wide characters to the terminal's width. A worktree's `facts.merged` counts a patch match the same way a branch's does.
  
  Library: `applyPlan` takes `RowSelection` rows (a row with an optional `repo`) and `ApplyOptions.dropped`.

## 0.9.3

### Patch Changes

- e0aaba5: A remote branch delete the remote refuses now fails its step with git's reason and what it means, such as `[remote rejected] (pre-receive hook declined): A hook on the remote refused the push.`, read from typed-git's per-ref push report instead of stderr.
- Updated dependencies [e0aaba5]
  - @osdlc/typed-git@0.12.0
  - @osdlc/typed-gh@0.14.1

## 0.9.2

### Patch Changes

- Updated dependencies [c58f58b]
  - @osdlc/typed-gh@0.14.0

## 0.9.1

### Patch Changes

- Updated dependencies [5598ee8]
- Updated dependencies [50a340a]
- Updated dependencies [65740a9]
  - @osdlc/typed-gh@0.13.0

## 0.9.0

### Minor Changes

- 43a4097: `pr-update dev` and `repo-cleaner dev` run the tool from a development checkout: `dev link <checkout>` makes the installed command run that checkout's source under Bun, `dev status` says which code runs, and `dev off` goes back. `PR_UPDATE_HOME` and `REPO_CLEANER_HOME` do the same for one run. `dev` is now a word for both tools: sweep a directory named `dev` with `repo-cleaner ./dev`, as with `apply`. The bin now loads `dist/bin.js`, built from the new `src/bin.ts`.

### Patch Changes

- Updated dependencies [43a4097]
  - @osdlc/cli-tool@0.12.0

## 0.8.0

### Minor Changes

- 7fe7f51: Output change: a remote on a host other than github.com is now named `host/owner/name` in the report, read with typed-git's `parseRemoteRepo`. Before, typed-gh read `owner/name` from any host, so one `owner/name` on two hosts was reported as a duplicate checkout. The `slug` field of `--output json` changes with it.

### Patch Changes

- Updated dependencies [7fe7f51]
  - @osdlc/typed-git@0.11.1

## 0.7.0

### Minor Changes

- 82d9841: A branch landed by rebase merge, cherry-pick or squash merge is now recognised without pull request data, and needs no grant when the content check agrees.
  
  - A third landing signal, patch equivalence, runs when a PR at the exact tip and ancestry both fail. It compares by `git cherry` patch id: commit by commit (`per-commit`), the branch squashed into one change (`squashed`), and, for a branch that moved on after a merged PR's head, that head squashed plus each later commit (`head-moved`). It applies to local branches, remote branches and worktrees.
  - A patch id is a heuristic, so a match alone still requires the `abandon-unmerged` authorization. A second check, `git merge-tree --write-tree` of the default branch and the tip (git 2.38 or later), must give the default branch's own tree to drop it; the outcome is in `facts.landing_content_confirmed` and the row's reason.
  - The row records `facts.landing = 'patch-equivalent'` and `facts.landing_check`. A branch that is only partly on the default branch lists the commits that are not in `facts.unmatched_commits` and in the investigation text.
  - It fails closed. A failing git call, unreadable output, a shallow clone, a missing merge base, an empty change, a merge commit in the range (for the commit-by-commit check), or any commit not on the default branch means the branch is not counted as landed.
  - The squashed check writes one unreferenced commit object and no ref, needs no git identity, and ignores `git replace` refs.
  - New exports: `assessLanding`, `patchEquivalent`, `Landing`, `LandingCheck`. Uses `cherry`, `commitTree` and `mergeTree` from `@osdlc/typed-git`.

### Patch Changes

- Updated dependencies [82d9841]
- Updated dependencies [ebe0e0d]
  - @osdlc/typed-git@0.11.0
  - @osdlc/typed-gh@0.12.1

## 0.6.1

### Patch Changes

- Updated dependencies [a4ca07d]
  - @osdlc/typed-gh@0.12.0

## 0.6.0

### Minor Changes

- bb61f10: `--version` prints the package version and exits 0.

### Patch Changes

- Updated dependencies [bb61f10]
  - @osdlc/cli-tool@0.11.0

## 0.5.2

### Patch Changes

- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0
  - @osdlc/typed-gh@0.11.0
  - @osdlc/typed-git@0.10.0
  - @osdlc/cli-tool@0.10.1

## 0.5.1

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [fdef74f]
  - @osdlc/cli-tool@0.10.0
  - @osdlc/command-seam@0.13.0
  - @osdlc/config-layers@0.8.0
  - @osdlc/typed-gh@0.10.0
  - @osdlc/typed-git@0.9.0

## 0.5.0

### Minor Changes

- c3f0d1d: The first release of `@osdlc/repo-cleaner` on npm. It finds what has been merged into the default branch and can go away: local branches, worktrees and remote branches, across one repository or many.
  
  - `sweepRepo` and `sweepRepos` classify each item `safe-to-delete`, `safe-to-keep` or `needs-investigation`, with the evidence behind the verdict and the command that would act on it. A merged pull request whose head is the branch tip, or a tip reachable from `<remote>/<default>`, settles most items. A sweep deletes nothing.
  - `planRepo`, `writePlan`, `readPlan` and `applyPlan` write the deletable rows as a plan and apply the ones a person approves. Each delete is compare-and-swap on the judged sha, each step is verified, the first failure stops the run and a receipt records every step. Rows that need `abandon-unmerged`, `discard-changes` or `confirm-open-pr` are dropped without that grant.
  - The `repo-cleaner` command sweeps the repository you are in, or a path, or the repositories in `<config-home>/repo-cleaner/config.yaml` with `--all`. `repo-cleaner apply` applies a plan. The directories are named `repo-cleaner`, moved by the `REPO_CLEANER_*` environment variables.
  - ESM only, compiled JavaScript with `.d.ts`, Node 22 or newer. `git` is required; `gh` is optional and `--no-gh` skips it. Licence `MIT OR Apache-2.0`.
- b3b7ecc: A worktree lock held by a dead process no longer blocks removal, and a live process inside a worktree now does.
  
  - A lock reason with a `pid <N>` token (optionally `start <time>`) is read as an owner claim. When that process is dead, or its start time (a timestamp precise to the second) differs from the lock's, the lock is stale: the worktree gets `facts.stale_lock`, no `locked-worktree` blocker, and `apply` runs a new `unlock-worktree` step before the remove. It checks the owner and the directory again just before the unlock and the remove, and `stale_lock` is part of the worktree fingerprint. A lock with no `pid` token, or a live owner, still blocks.
  - A new `live-process` blocker covers any process other than an idle shell (`sh`, `bash`, `zsh`, `fish` with no child processes) whose working directory is inside the worktree. Idle shells are listed in `facts.idle_shells`. When the process table cannot be read, the worktree gets a `process-probe-failed` blocker instead.
  - New `ProcessProbe` port (`alive`, `holders`; `probe` is required on `gatherWorktrees` and `classifyWorktree`) with a default over `ps` and `lsof` run through `@osdlc/command-seam`. Pass `probe` to `sweepRepo`, `sweepRepos`, `applyPlan`, `gatherWorktrees` or `classifyWorktree` to replace it. Exports: `defaultProcessProbe`, `parseLockOwner`, `parseLsofCwd`, `isIdleShell`, `worktreeUnlockCommand` and the types.
  - The receipt's step `action` gains `unlock-worktree`. Uses `worktreeUnlock` from `@osdlc/typed-git`.

### Patch Changes

- Updated dependencies [7addea1]
- Updated dependencies [f013f38]
- Updated dependencies [3d6d087]
- Updated dependencies [f013f38]
  - @osdlc/cli-tool@0.9.1
  - @osdlc/command-seam@0.12.1
  - @osdlc/typed-gh@0.9.6
  - @osdlc/typed-git@0.8.2

## History before the first public release

These versions were never published. The first release of `@osdlc/repo-cleaner` on
npm is 0.5.0, and the entry for it is added above this section when it is released.

### [0.4.3] (unpublished)

#### Added

- `VENDOR_DIRS` export.

#### Changed

- Stops depending on an internal wrapper for its directory names.
- The directory vendor is `repo-cleaner` and the override variables are `REPO_CLEANER_*`, in place of an internal vendor name.
- The `FLEET_ROOT`, `FLEET_*` and `FLEET_MACHINE_CONFIG` variables are no longer read; there is no fallback, and the replacements are `REPO_CLEANER_ROOT`, `REPO_CLEANER_*` and `REPO_CLEANER_MACHINE_CONFIG`. The config directory paths themselves do not change.
- Compiled JavaScript with `.d.ts` for Node, in place of TypeScript source for Bun.

#### Fixed

- The current-worktree check uses `@osdlc/path-guard`: a cwd is placed by its real path, `..` taken
  through a symlink included, and a cwd that no longer exists below a symlinked parent still counts.
- Git reads use the typed git client's soft door and its new API.
- Path containment is separator-aware, so a sibling directory that shares a path prefix is not
  counted as inside.

### [0.3.0] - 2026-10-06 (unpublished)

#### Added

- **Plan and apply.** `planRepo`, `writePlan` and `readPlan` write and read the
  deletable rows of a sweep with a fingerprint of each. `applyPlan` sweeps
  again, drops rows that moved or lack an authorization, deletes
  compare-and-swap, verifies each step and writes a receipt. A host passes its
  re-ranking as the `annotate` hook.
- **`repo-cleaner apply`, `--branch`, `--write-plan`, `--plan-out`.** The CLI
  plans and applies on its own, and runs on `defineCli`/`runMain`.
- **`worktreeRemoveCommand` / `worktreePruneCommand`.**

#### Changed

- Every emitted command quotes its words for the shell, so a path with a space
  pastes as one argument.
- **BREAKING:** "Nothing to sweep" exits `10`, not `2`, which means a malformed
  command.

### [0.2.0] - 2026-10-05 (unpublished)

#### Added

- **Worktree blockers.** A worktree that is locked, has files flagged
  skip-worktree or assume-unchanged, holds a nested repository in an
  untracked or ignored directory, or shares its branch with another worktree
  is `needs-investigation` with no command and `deletable: false`.
  `facts.blockers` names each one, and the investigation parts say what to
  do about it.
- **Named authorizations on every row.** `requires` lists what a delete of
  the row needs approved: `abandon-unmerged` (commits not on the default
  branch or an exact-head merged PR, counted in `facts.unique_commits`),
  `discard-changes` (a dirty worktree), `confirm-open-pr`. `deletable: false`
  marks rows kept for structure. `requiresNote` renders them.
  `proposedCommands` (`--commands`) leaves out rows that need one.
- **Fetch before classifying.** `SweepOptions.fetch` runs
  `git fetch --prune --quiet --no-write-fetch-head <remote>` first; a failed
  fetch makes that repository an error row. `RepoInfo.fetched` records it. The
  CLI fetches by default; `--no-fetch` turns it off.

#### Changed

- **BREAKING: `investigation_prompt` became `investigationParts`.** A list of
  sentences rather than one string, so a host can append its own before
  rendering.
- **BREAKING: task-derived verdicts are gone.** A host applies them to
  the returned rows. Every git-derived verdict already outranked them, so
  nothing in the ladder moved.
- **PR state reads through the typed GitHub client** rather than a hand-rolled
  `gh pr list --json` and `JSON.parse`.
- **A merged PR is landing proof only on an exact head match.** It must come
  from this repository, target the default branch, and have the branch tip as
  its head commit. Otherwise `facts.pr.evidence` names the gap (`head-moved`,
  `other-base`) and the row needs investigation. Fork PRs are ignored.
  Local-branch `facts.sha` is the full sha.
- **BREAKING: local-branch ancestry is measured against `<remote>/<default>`.**
  A branch merged only into an unpushed local default branch is no longer
  `safe-to-delete`. The local default is used only when there is no remote,
  and a missing remote-tracking ref leaves ancestry unknown. The fact is
  renamed `ancestor_of_remote_main`, and `facts.compare_against` names the ref.
- **BREAKING: branch deletes are compare-and-swap on the judged sha.** Local
  rows propose `git update-ref -d refs/heads/<b> <sha>` in place of
  `branch -d` / `-D`; remote rows propose
  `git push --force-with-lease=refs/heads/<b>:<sha> <remote> :refs/heads/<b>`
  in place of `push --delete`. Both refuse when the branch moved after the
  sweep. `localDeleteCommand` / `remoteDeleteCommand` are exported.

#### Fixed

- A slashed default branch name is read whole: `release/v2` stays
  `release/v2` rather than becoming `v2`.

### [0.1.0] - 2026-09-13 (unpublished)

The sweep was extracted into a standalone package; a host's own knowledge
stays outside it, as an annotation over the returned inventory.

#### Added

- **`sweepRepo` / `sweepRepos`.** A repository's local branches, worktrees and
  remote branches, classified `safe-to-delete` / `safe-to-keep` /
  `needs-investigation`, each row carrying the evidence behind its verdict and
  the command that would act on it. Read-only.
- **Multi-repository resolution.** What an entry names is read off the disk:
  a checkout names that repository, anything else is searched for the
  checkouts under it. The report says what that search cost — entries
  searched, directories read, checkouts found — and an enormous tree says so
  on stderr mid-walk rather than after it. Candidates de-duplicate on the main
  checkout, so a linked worktree collapses into the repository it belongs to.
  An entry that resolves to nothing is reported, never dropped.
- **Duplicate checkouts.** `SweepResult.duplicates` lists each remote that
  two or more separate main checkouts share, and the text report opens with a
  "Duplicate checkouts" section. A linked worktree is not a duplicate. Report
  only.
- **Per-repository error containment.** A repository that cannot be read
  becomes an `error` row and the sweep continues. Single-repository callers
  check the field.
- **The config file is `@osdlc/config-layers`'s machine file** —
  `<config-home>/repo-cleaner/config.yaml`, Zod as the contract, never
  throws, relocated by `REPO_CLEANER_MACHINE_CONFIG` or `--config`. It
  carries `paths:` as well, so a `repos:` entry says `{dev}` instead of
  spelling a directory twice.
- **The `repo-cleaner` CLI.** Scope is opt-in: a bare invocation sweeps the
  repository you are standing in, `--all` reaches the config file, and
  positional paths name repositories directly. `--output json`, `--commands`,
  `--scope`, `--no-gh`, `--keep`.
