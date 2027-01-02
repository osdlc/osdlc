# @osdlc/pr-update

## [Unreleased]

## [0.22.3] - 2027-01-02

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.1
  - @osdlc/code-host@0.12.0
  - @osdlc/typed-git@0.25.4
  - @osdlc/ecosystem@0.2.4

### Fixed

- e8ba433: on GitHub, the project root's pull requests are listed from the repository `--remote` names. Before, gh chose between the clone's remotes, so with a remote named `upstream` and the default `--remote origin` the upstream's pull requests were listed as `origin`'s.

  Added: `CodeHostTarget` has `remote`, set for the project root, and `selectedCodeHostFor` takes `resolveAlias`.

## [0.22.2] - 2026-12-30

### Changed

- Updated dependencies:
  - @osdlc/trust-repo@0.7.0

## [0.22.1] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/code-host@0.11.4
  - @osdlc/cli-tool@0.29.0

## [0.22.0] - 2026-12-28

### Added

- bbfa0d6: `update --jobs <n>` and `pr_update.jobs` update several repositories at once, and a host's event loop stays free while PRs are updated. `UpdateEnv.gitAsync` runs each PR's git steps asynchronously, and `runVerb`, a generator's `run` and, for `runUpdate`, `locate` may return a promise.

  **Breaking:** `RunVerb` and `Generator.run` now return a result or a promise of one, and `standalonePorts().runVerb` returns a promise. Code that calls them itself must await the result; code that supplies them needs no change. `UpdateEnv` no longer extends `SurveyEnv`, because its `locate` may return a promise: type an environment passed to both `runSurvey` and `runUpdate` as `UpdateEnv & SurveyEnv`. `PrUpdateConfig` has a new required key, `jobs`: build the config with the schema, which defaults it to 1. After a signal kills a repair agent, `update` now exits once it has cleaned up, or after 5 seconds, not always after half a second.

### Changed

- a6beb84: The JSON output of `update --apply`, and its `--report` file, now say what the pruning at the end of the run removed, left and could not remove, under `pruned`; it was only in the notes. `mirror prune --dry-run` now lists a locked worktree as one it cannot remove, as the real prune does. A locked run worktree whose folder is gone is reported by itself, not as a failure of its clone.
- 9778f66: Two new ways for a repair agent to handle a rebase that stops on conflicts, so they can be compared with today's new session at each stop. `repair.session: resume` keeps one agent session for a PR and resumes it at each later stop. `on_rebase_conflict: handoff` gives the rest of the rebase to one session, which runs git itself; the result is pushed only when every commit is still there, in order, with its author and message, and only commits that conflicted were changed. Each `repaired` entry for a rebase stop now has `mode`, `stops` and, for a kept session, `session`. Nothing changes without the new settings.
- fce5634: `update` over a whole repository now updates each stack in one run, parent first, without `--restack`. A run that names PRs with `--pr` or `--branch` still updates only those; `--restack` or `pr_update.restack: true` adds their stack ancestors, as before. `--no-restack` or `pr_update.restack: false` keeps one level per run. `pr_update.restack` has no default value any more: a host that reads it gets `undefined` when it is not set.
- acff9e3: On Windows, pr-update now checks who owns a folder and who can write to it before it works in it or deletes from it, as it does on macOS and Linux. It reads the folder's access list with the Windows PowerShell that ships with Windows. A clone directory, managed clone, found checkout or worktree folder that another account can write to is refused, and the message names the account and the `icacls` commands that take the access away. The default folders under your user profile pass. A checkout or clone directory made at the top of a drive, such as `C:\src`, is usually open to every signed-in user, so it is now refused until you run those commands.
- Updated dependencies:
  - @osdlc/agent-call@0.20.0
  - @osdlc/agent-seat@0.18.0
  - @osdlc/cli-tool@0.28.0
  - @osdlc/code-host@0.11.3
  - @osdlc/ecosystem@0.2.3
  - @osdlc/ref-lease@0.4.5
  - @osdlc/trust-repo@0.6.5

### Fixed

- 3c7d5ea: a `repair` on a PR that touches a submodule no longer ends the run with `EISDIR`.

  - A conflict in a submodule is never given to `repair`, even beside other conflicts, nor to a resolver, `lockfile_install` or generator whose paths cover it. Such a rule used to push the PR's own commit without a word. The PR is reported as a `conflict` that names the two commits and says it has to be settled by hand. Its branch stays as it was, and the run goes on with the next PR. With `on_rebase_conflict: handoff`, the session is told to leave the rebase at a later stop that has one.
  - A PR whose base moved a submodule with no conflict can be repaired, and keeps the commit the base picked.
  - A repair that changes the commit a submodule is at, or adds a repository to the worktree, is rejected, and nothing is pushed. It may check a submodule out at its pinned commit. The prompt of the built-in agents says so.
  - A submodule that the base removed, or replaced with a folder, is no longer committed to the PR again when a conflict beside it is resolved.
  - A submodule that will not check out ends the PR before `repair` is called, not after it.
  - With `submodules: off`, a submodule checkout that a repair or a `verify` verb left behind no longer moves the pointer the update commits.

## [0.21.10] - 2026-12-26

### Changed

- Updated dependencies:
  - @osdlc/agent-seat@0.17.0

## [0.21.9] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/agent-call@0.19.2
  - @osdlc/agent-seat@0.16.3
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/config-layers@0.13.3
  - @osdlc/ecosystem@0.2.2
  - @osdlc/trust-repo@0.6.4
  - @osdlc/ref-lease@0.4.4
  - @osdlc/typed-git@0.25.3

### Fixed

- b00c58d: `pr-update config unset` removes a key that the schema does not know when the layer's file has it under `pr_update` or `code_host`. Such a key makes the whole config invalid, and it could only be removed by hand. When the config is invalid already, `unset` now writes the file and warns about what is still wrong, so a file with two unknown keys is repaired one key at a time. It used to refuse a change that left anything wrong.

### Security

- 4e601c6: the note that says why a checkout is not used, because its `origin` is on another port than `--repo` names, shows that remote as `host:port/owner/repo`. It repeated the URL, with any credential written into it. If you keep one there and shared such output, replace it.
- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.21.8] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/code-host@0.11.2
  - @osdlc/command-seam@0.16.2
  - @osdlc/typed-git@0.25.2

### Fixed

- 08d2e85: a tag or a local branch named like a tracking ref (`origin/main`) no longer stands in for it. git reads such a short name as the tag or local branch first, so drift was measured against it, the unpushed-work guard could miss local commits, and an update could be built on it.

  Fixed: a conflict that a repair fixed at a rebase stop is not counted among the ones resolvers resolved.

  Fixed: PRs the run did not reach, because it was stopped by a signal or had no worktree to go on in, are listed under `skipped` with why. They were missing from the output.

  Fixed: Ctrl-C reaches the repair agent when a global flag comes before the command, as in `--json update`.

  Fixed: `--report` removes an earlier run's report as soon as the command line parses, so a refused bare `--branch` leaves none behind. `--keep-failed` and `--discard-kept` without `--apply` are refused before anything is listed or fetched.

  Fixed: a project command that `pr-update.local.yaml` turns off (`agent: null`, `resolvers: []`) never runs, so it no longer needs the repository trusted.

  Fixed: `guards.reviewed: rebase` turns that guard off without turning off `max_rebase_commits`.

  Fixed: a recorded failure older than 30 days no longer keeps a PR skipped.

  Fixed: a `submodule.<name>.update` setting from a PR's `.gitmodules` is not left in the repository's config.

  Comments and docs corrected: which config keys only a standalone run reads, which keys the trust gate covers, what `mirror list` lists, and the shape of an error report.

## 0.21.7

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.21.6

### Patch Changes

- Updated dependencies [176da96]
  - @osdlc/code-host@0.11.0

## 0.21.5

### Patch Changes

- Updated dependencies [d66636b]
- Updated dependencies [fb7c232]
  - @osdlc/code-host@0.10.0

## 0.21.4

### Patch Changes

- Updated dependencies [6cec984]
  - @osdlc/code-host@0.9.0

## 0.21.3

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.21.2

### Patch Changes

- e2bf2e2: Finds a repository kept as a bare store with its worktrees beside it, through `@osdlc/ecosystem`'s locator, and resolves the roots for a caller in one of its worktrees; the README describes the behaviour.
- 0e9386e: Every git command pr-update runs now goes through a typed `@osdlc/typed-git` call: the preflight's remote read, a new clone's credential helper and first fetch, the foreground `git maintenance run`, the submodule sync and the `submodule.*` config it saves and puts back, and the rerere check's `hash-object`. What they run and report is unchanged. A `submodule.*` URL that holds a newline is now saved and restored whole. A remote whose name starts with `-` is refused in preflight with its own message, with or without `--repo`.
  
  Which git directory owns a run worktree or a kept tree is read with `resolveGitDirs`. A record that cannot be read, its back-pointer included (a symbolic-link loop, a permission error), still fails rather than reading as no owner, so the tree is handled only under its clone's lock. A tree whose `.git` file names a whole repository, as a submodule's does, now counts as that repository's, not as the folder two above it; a `.git` that is a symbolic link is followed, as git follows it.
- Updated dependencies [e2bf2e2]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/ecosystem@0.2.0
  - @osdlc/ref-lease@0.4.2
  - @osdlc/trust-repo@0.6.2
  - @osdlc/typed-git@0.25.0
  - @osdlc/agent-seat@0.16.1
  - @osdlc/code-host@0.8.11

## 0.21.1

### Patch Changes

- Updated dependencies [82666f5]
- Updated dependencies [0760346]
  - @osdlc/agent-seat@0.16.0
  - @osdlc/cli-tool@0.24.1

## 0.21.0

### Minor Changes

- 184730d: `update` no longer runs git in a kept worktree's owner only because the owner holds pr-update's clone marker (`pr-update-clone.json`). Before it lists or discards a kept tree through an owner other than a clone the run uses, it checks that owner as `kept push` does. An owner a record spells through `..` is refused. One that holds the marker must be a clone in the clone directory (`<dir>/<host>/<owner>/<name>.git`) that passes the clone checks. Any other owner, except the checkout serving the run and the project root, must have a git directory and `config` that no one else can write. When the check fails, the tree and its owner are left alone, the PR is skipped with `kept worktree <path> stays: <why>`, and `--discard-kept` lists the record in `keptRefused`.
  
  `kept push` and `mirror prune` also refuse a claimed clone outside the clone directory, and, for one named as a clone is, say how to name its directory. `kept push` takes `--mirror-dir`, as `mirror list` and `mirror prune` do. A tree kept by `update --mirror-dir <dir>` needs the same flag. A dead run worktree whose owner is a clone of another clone directory is pruned only by `mirror prune --mirror-dir <that dir>`. `mirror prune` runs no git in a kept tree's owner that fails the check; the tree stays.
  
  For library hosts: `ManagedClones.cloneDir()` is new and optional, and is called on the host, so it may be a method. Without it, a kept tree whose owner claims to be a clone, and is not one the run uses, is left alone.
- c2736a4: A headless repair takes several API keys. The agent's key variable
  (`ANTHROPIC_API_KEY` for claude, `CODEX_API_KEY` for codex, `CURSOR_API_KEY`
  for cursor) may hold a list separated by commas or whitespace, the format the
  `claude-pr` action already takes. The keys are tried in order: one that is
  rejected or out of credit is passed over with a notice that names it by
  position, and is not tried again for the rest of the run. When every key is
  dead the repair gives up with a note that says so, and later repairs start no
  agent. Before this, a list was passed to the agent as one key, and every repair
  failed with "Invalid API key". `interactive` and `terminal` mode give the session
  the first key. New exports: `REPAIR_KEY_VARS`, `repairKeyRing` and
  `HeadlessRepairOptions`, whose `keys` and `notice` `agentRepair` now takes.

### Patch Changes

- Updated dependencies [c2736a4]
  - @osdlc/agent-call@0.19.0
  - @osdlc/agent-seat@0.15.2

## 0.20.5

### Patch Changes

- Updated dependencies [1bc5229]
- Updated dependencies [10486cd]
  - @osdlc/agent-call@0.18.0
  - @osdlc/agent-seat@0.15.0

## 0.20.4

### Patch Changes

- 67b86c6: Fixed: a run's cleanup of a killed run's scratch worktree judged the killed run by its pid alone,
  so when another process had since taken that pid, the worktree stayed until a prune removed it.
  It now judges by prune's rule: the run is over when no process has the pid, or when the process
  with it started more than 10 minutes after the time in the worktree's `<pid>.<time>` name. A
  scratch worktree not named `<pid>.<time>` now stays, as prune leaves it.
- Updated dependencies [e798e91]
- Updated dependencies [4a5a1c7]
  - @osdlc/agent-call@0.17.0
  - @osdlc/agent-seat@0.14.0
  - @osdlc/config-layers@0.13.1

## 0.20.3

### Patch Changes

- Updated dependencies [b1bc2bc]
  - @osdlc/agent-seat@0.13.0

## 0.20.2

### Patch Changes

- Updated dependencies [90d217b]
  - @osdlc/agent-seat@0.12.0

## 0.20.1

### Patch Changes

- Updated dependencies [cd3c10f]
- Updated dependencies [cd3c10f]
- Updated dependencies [fba8690]
  - @osdlc/agent-call@0.16.0
  - @osdlc/agent-seat@0.11.0
  - @osdlc/typed-git@0.24.0
  - @osdlc/code-host@0.8.9
  - @osdlc/ecosystem@0.1.2
  - @osdlc/ref-lease@0.4.1
  - @osdlc/trust-repo@0.6.1

## 0.20.0

### Minor Changes

- b648ed0: `standaloneTargetHome(cfg, { env, git })` is the standalone run's `Ports.targetHome` on its own, for a library host: each repository's run worktrees, kept trees and attempt records go where `pr-update` itself puts them, so `pr-update kept push` finds a host's kept tree. It reads only `attempts`, `lease` and `repair.timeout_seconds` from `cfg`. `standalonePorts` builds its `targetHome` with it.

### Patch Changes

- 3ee0b14: The check that a run folder's run is still alive now calls file-lock's `sameProcess` with the new `toleranceMs` option set to the 10-minute margin, instead of repeating its rule. The rule is unchanged for every folder name `update` writes. A hand-made name is now read as `sameProcess` reads a number: `<pid>.0` counts as alive while the pid is, and a time below 10^11 is read as seconds.
- Updated dependencies [8614b27]
  - @osdlc/file-lock@0.5.0
  - @osdlc/ecosystem@0.1.1

## 0.19.0

### Minor Changes

- b4041bb: `update` now checks a `--repo` target's trust before it clones or fetches the target, not after. An untrusted target is no longer downloaded only to be skipped: its PRs are skipped `untrusted:` and nothing is cloned or fetched. `update --apply` in a terminal asks about an untrusted target first, before the question about cloning; a yes records the grant, as `pr-update trust` does. Without a terminal, or in a rehearsal, the target is skipped without asking. Under `checkout: local` a target with no checkout is not asked about, since it is never cloned. `--trust` answers yes for one run and saves nothing; the new `--no-trust` answers no and asks nothing. Since the check runs before PRs are selected, you may be asked about a repository that turns out to have no PR to update, and an untrusted target's kept worktrees are left alone even under `--discard-kept`.
  
  **Breaking for a library host that supplies its own `UpdateEnv.targetTrust`:** the gate now receives a `TrustTarget` (exported) instead of a `TargetCheckout`, and must handle a null `path` and `source`: that is a target not cloned yet, trusted by `host/owner/name`. A gate typed `(target: TargetCheckout) => …` no longer compiles. `targetTrustGate` takes a `TrustTarget` too. `TargetCheckout` now extends `TrustTarget`. `ManagedClones.provide` leaves a target that is already `unserved` as it is.

### Patch Changes

- e4f32ff: A target's `git-ref` record and lease run git on the target's own runner, through ref-lease's new `runner` option, so a run started from a git hook clears the hook's `GIT_DIR` and related variables there as it does for the target's other git calls. They no longer set `GIT_DIR` and `GIT_COMMON_DIR` to the target's repository instead. The exported `refAttemptStore` and `refBranchLease` take `runner` too.
- 588ea5d: `pr-update help update --full` lists exit 1 and exit 2 once each, in `update`'s own words. Before, the shared line for 1 and `update`'s line for 1 were both shown, and 2 had only the shared line.
- Updated dependencies [258b109]
- Updated dependencies [6bf2bfa]
  - @osdlc/cli-tool@0.24.0
  - @osdlc/ref-lease@0.4.0

## 0.18.1

### Patch Changes

- 6f3caae: Fixed: one repository whose run worktree cannot be made no longer ends the whole `update`
  run. When the cleanup of a dead run's scratch worktree or `git worktree add` fails for a
  repository (its base branch is not on the remote, say), each of that repository's PRs now
  ends `failed` with `the run worktree could not be set up: <why>`, and the run goes on to the
  next repository. Before, the error stopped the run, and every later repository was left
  without a result. The failure says nothing about the PRs, so it is not recorded as a failed
  attempt and does not hold them back on the next run. A managed clone's lock is let go at once. For a library host, `updateAll` returns
  those results instead of throwing.

## 0.18.0

### Minor Changes

- 5c7efc8: **Breaking:** your own hooks no longer run in the project root's run
  worktrees, so a pre-push hook no longer runs on pr-update's pushes. Put a check
  you need before a push in `verify:` instead.
  
  **Breaking:** git commands pr-update runs in a run worktree, a kept tree or a
  `--repo` target get a `PATH` holding only the absolute entries of yours, so a
  program git starts by name (`ssh`, a `!` credential helper, `gpg`) is no
  longer found on a relative entry. Put such a program on an absolute `PATH`
  entry.
  
  Fixed: hooks a PR commits no longer run in the project root's run worktrees.
  In a repository with a relative `core.hooksPath` such as `.husky`, the
  `worktree add`, the checkout of the PR's head and the push in the root's run
  worktree ran the hooks the PR's author committed, with no trust gate. Every
  git command in a run worktree or kept tree, the project root's included, now
  runs with hooks off. The root's own fetch, survey, PR listing and branch
  mode's sync, in your checkout, keep its hooks.
  
  Fixed: hooks stay off when pr-update runs from a git alias or hook started as
  `git -c core.hooksPath=.husky`. git passes that setting on in
  `GIT_CONFIG_PARAMETERS`, which it reads after the `GIT_CONFIG_COUNT` entry
  that turned hooks off, so a target's checkout ran the PR's hooks. The setting
  is now also appended to `GIT_CONFIG_PARAMETERS` (typed-git's `gitConfigEnv`).
  The same goes for `maintenance.auto=false` and `gc.auto=0`: an inherited
  `-c gc.auto=…` no longer starts a background `gc` in a managed clone after its
  lock is let go. They are set with hooks off, so they reach every git call
  pr-update makes in a `--repo` target and in the project root's run worktrees
  and kept trees, and a target's `git-ref` record and lease. So pr-update's own
  rebases, merges, commits and pushes there no longer start `gc --auto`, and in
  a located checkout neither does its fetch. The project root's own fetch still
  can, and so can your own git commands in any checkout.
  
  A managed clone's credential helper names `gh` by its absolute path, found on
  the absolute `PATH` entries only, so a `gh` a PR commits never runs as the
  helper when `.` is on `PATH`. When no `gh` is found that way, no helper is set,
  a note says so, and the clone's fetches and pushes use the helper your git
  config names: put `gh` on an absolute `PATH` entry before the clone is made,
  or run `gh auth setup-git`.
  
  Fixed: with a relative entry such as `.` on `PATH`, git in a run worktree
  could start a program the PR commits: the `ssh` of a push or fetch over ssh,
  your global `!gh auth git-credential` helper, or `gpg`. Every git command
  pr-update runs where a PR's files are checked out, and in a `--repo` target,
  now gets a `PATH` with only the absolute entries of yours (command-seam's
  `absolutePathEntries`); with none left, `/usr/bin:/bin` on Linux and macOS.
  
  With `--keep-failed` on a managed clone, keeping a failed PR's worktree and
  adding the run worktree back happen under the clone's lock, so a
  `mirror prune` cannot remove the clone between the two. When another run
  holds the lock, the tree is not kept, `keepError` says `mirror busy`, and the
  run goes on.
  
  Answering the first-run question holds the lock file `<machine file>.lock`
  while the machine file is read and the answer written, taken over once its
  holder has exited or it is ten minutes old, so of two runs answering at once
  the first answer is the one saved. The question is asked outside the lock. A
  run whose answer was not the one saved, or that was given another directory,
  does not adopt the saved one: it clones nothing, and its targets with no
  checkout are skipped with a note that says what the file holds and that
  `pr-update mirror enable` or `pr-update mirror disable` changes it. The same
  holds when the file is edited while the question is on screen.
  
  The scratch branch a run checks a PR's head out on, and a kept tree's branch,
  are made with `--no-track`, so a run writes no `branch.<name>.remote` or
  `.merge` keys into a located checkout's `.git/config`.
  
  `mirror prune --discard-kept` removes a kept worktree only through the clone
  being pruned: the clone must list it, and the tree's own `.git` file must
  name that clone. A kept tree of a moved clone, or one another git directory
  owns, stays with its clone and the reason (run `git worktree repair` in the
  clone), in `--dry-run` too. A kept tree still on disk whose
  record names the clone keeps the clone too when the clone's list does not
  show it (its record folder in the clone was dropped by a `git worktree prune`
  that ran while the cache was not mounted, say). `--discard-kept` removes such
  a tree as a plain folder, but never a live run's worktree, nor one whose
  `.git` names another git directory, nor one whose `.git` cannot be read.
  
  Pruning never takes a path it cannot read for one that is not there: an
  `lstat` that fails with anything but "no such file" (such as `EACCES`) is an
  error, reported for that one entry under `failed`, and the rest are still
  pruned; a size it cannot count is shown as 0. The same goes for the folders a
  prune walks to find run worktrees, kept-tree records, clones and leftovers:
  one it cannot list or look into is reported under `failed` as
  `could not be read`, and its siblings are still pruned. `mirror list` notes
  such a path and lists the rest. A dead run's worktree whose owning git
  directory cannot be read is left and reported, and so is a clone with kept
  trees whose `kept/` folder, or a record in it, cannot be read, and a clone
  whose last-used stamp or lock cannot be read, or whose lock cannot be taken.
  When the machine file cannot be read, no clone is removed for its age.
  Everything a prune removes passes one check first (the folder rule, the
  owner's `git worktree list`, the clone's lock), and `--dry-run` passes it too.
  A clone's dead run worktree in a folder that cannot be read keeps the clone.
  `survey --help` says it also writes a managed clone's last-used stamp and its
  lock file, and what the `git maintenance run --auto` after the clone's fetch
  writes.
  
  A worktree is removed with one `git worktree remove --force`. When git
  refuses (a worktree locked with `git worktree lock`, say), that is a failure,
  reported under `failed`, its clone stays, and pr-update never deletes its
  folder or git's record of it by hand. `update` likewise leaves a killed run's
  scratch worktree that git will not remove, and its branch. One lock is git's
  own: a `git worktree add` that was killed leaves its worktree locked with the
  reason `initializing`. A run worktree whose run is over, locked with exactly
  that reason, is unlocked and removed; any other lock is still refused.
  
  When git will not remove a run's own worktree at the end of `update`, the
  PR it last served keeps its outcome, its result says so in the new
  `worktreeLeft`, and the text adds `worktree left: <why>`.
  
  With `--keep-failed`, when the run worktree that comes after a kept one
  cannot be added, the kept tree and its record stay, `keepError` says so, and
  the run updates no more PRs in that repository.
  
  A kept record no longer leads a removal to a folder it does not own. A tree
  removed as a plain folder because a record names it (`mirror prune
  --discard-kept` for a tree its clone does not list, or a discard whose
  record's git directory is gone) stays when it is a live run's worktree, when
  its `.git` names another git directory, or when its `.git` cannot be read. A
  record naming a live run's worktree that is not on the record's branch is
  refused, and `mirror prune` counts a live run's worktree as in use whatever a
  record says.
  
  `mirror prune --dry-run` reads a clone's lock with file-lock's
  `readHeldLock`, as a claim does, so it calls a clone busy exactly where the
  real run would.
  
  A machine file that is read but not valid (a YAML error, no mapping, or a
  value the schema refuses) is treated like one that cannot be read: no clone
  is removed for its age unless you pass `--older-than` or `--all-clones`, and
  the clone directory is reported once under `failed`. A key the schema does
  not know still leaves the age as read.
  
  A worktree, kept tree or clone that a prune leaves whole because it cannot
  list or empty a folder in it now names the fix, `chmod -R u+rwX <path>`.
  
  The note for a `--repo` target with no checkout and no clone follows the
  machine file. With consent to clone, it says `update --apply` will clone it.
  With `checkout: local`, it names the file that says so and
  `pr-update mirror enable`, which changes it.
  
  A verify command that fails writing only to standard output, as many test
  runners do, is now named with the last line it printed, as in
  `verify \`check\` failed: 1 test failed`. Before, the reason ended at
  `failed: `.
- 7e8895f: New command: `pr-update kept push <pr> --to <remote-or-path> [--branch <name>] [--force]`
  copies a failed PR's kept worktree out of pr-update's cache. It pushes the tree's HEAD commit to a
  remote of the repository, a URL or a local repository, as `kept/<owner>-<name>-<number>` or
  `--branch`. The pushed branch is the person's, so it is never under `pr-update/`, which pr-update
  makes and deletes: a `--branch` starting `pr-update/` is a usage error. The git directory that
  owns the tree is checked first, as a run checks a managed clone or a located checkout, and is not
  used when it or its `config` belongs to another user or others can write it. `<pr>` is a number of the project root's repository, or of `--repo`, or
  `owner/name#<number>`. A branch already there is refused unless `--force`, which replaces it with
  a `--force-with-lease` pinned to the commit it held. The tree is found through its record and is
  not changed. Hooks are off in the repository pushed from; a local repository pushed to runs its
  own receive hooks, as a server does. `--json` prints `{ repo, number, worktree, sha, to, branch,
  replaced }`. It exits 1 when the PR has no kept worktree, its owning git directory is not used,
  the branch is there without `--force`, or the push fails.
  
  `kept` is a command group, as `mirror` and `trust` are: the noun for what is acted on, then the
  verb.
- a0cce01: **Breaking:** a `--repo` given as a URL is refused as a usage error. Pass
  `owner/name` or `host/owner/name` instead.
  
  **Breaking:** `RepoTarget` has new required fields: `host`, `source`, `remote`
  and `found`. Code that builds a `RepoTarget` must set them. For the project
  root: its host (null when its remote names none), `source: 'root'`, its
  remote, and `found: null`.
  
  `survey` now measures a `--repo` target in a checkout already on your machine.
  It looks under the roots listed in the shared `~/.config/osdlc/repositories.yaml`,
  or, with none listed, beside the project root, and matches each checkout's
  `origin`. A shallow checkout is skipped. A checkout found this way is fetched
  and measured through its `origin`, whatever `--remote` says, with no tags, no
  `FETCH_HEAD` and no pruning, so refs its own fetch lines keep under `origin/`
  stay. A `--repo` target's PRs are listed on its own host: through the project
  root's code host when it is on the host of the project root's `origin`, else
  through GitHub over `gh` with `GH_HOST` set to that host. Hosts are compared
  without a port, and an SSH config alias in the project root's remote counts
  as the host `ssh -G` resolves it to. When a target has
  no checkout, a note names the roots searched and the file that sets them. The
  JSON report gives each repository `checkout: { path, source }` (`root`,
  `located` or `clone`), or `null`.
  
  `--repo` takes `host/owner/name` as well as `owner/name`. A bare `owner/name`
  means the host of the project root's `origin` when that is GitHub, else
  github.com. Targets are
  lower-cased, so `Acme/API` and `acme/api` are one, and `--pr owner/name#N`
  matches in any letter case. A `--repo` that is neither form, or one
  `owner/name` on two hosts in one run, is a usage error.
  
  pr-update has a machine file, `~/.config/osdlc/pr-update/config.yaml`
  (`PR_UPDATE_MACHINE_CONFIG` names another, as an absolute path), for the
  settings of the clone cache: `checkout`, `mirror_dir` and
  `mirror_max_age_days`. A project's `pr-update.yaml` cannot set them.
  
  For library hosts:
  
  - `Ports.locate` is now called with a lower-cased `owner/name` and a second
    argument carrying the host, and may return `{ path, source, remote, others }`
    to name the remote a checkout is read through and the repository's other
    checkouts, which the `unpushed_local` guard also reads. A `locate` that
    takes one argument and returns a path works as before. A checkout returned
    either way is fetched without tags or `FETCH_HEAD`, and without pruning
    unless its `source` is `clone`.
  - A target other than the project root is lower-cased everywhere: in the
    report's `repo`, in `owner/name#N` keys, and in the `repo` of attempt keys.
    An attempt record a host's store holds under a mixed-case `repo` is no
    longer matched, so that PR may be tried once more.
  - Each repository in the report has a `checkout` field. It is optional when a
    report is parsed, so an older report still parses.
  - A `--repo` that is not `owner/name` or `host/owner/name`, such as a URL,
    is now refused.
  - `standalonePorts` takes a fifth argument, `StandalonePortsOptions`:
    `git` and `env` for its `locate` and `targetHome`, `locator` for its
    `CheckoutLocator`, and `clones`, the run's managed clones.
  - `RepoTarget` has new required fields: `host`, `source` (`root`, `located`
    or `clone`), `remote` and `found` (the `FoundCheckout` `locate` returned,
    or null). Code that builds one must set them.
  - `runUpdate` now updates every `--repo` target with a checkout, not only
    the project root, in a worktree from that checkout. `UpdateEnv.targetTrust` is its
    trust gate: asked once per such target, it gives null to go on or the
    reason to skip the target. Without it no target is checked, and a host's
    trust rules apply only through `Ports.resolveVerifyVerbs`.
  - `selectedCodeHostFor` takes `projectRoot`, and a `SurveyEnv.codeHost`
    factory is called with a `CodeHostTarget` (now exported): for a target other
    than the project root it carries `host` and `onRootHost`.
  - `SurveyEnv.resolveAlias` resolves an SSH config alias in the project root's
    remotes when a run has `--repo` targets; by default it asks `ssh -G`.
    `LocateTarget.host` carries no port.
- 6af5996: **Breaking:** the trust store moved to `~/.local/state/osdlc/pr-update/trusted/`,
  and trust granted by an earlier release no longer counts. Run `pr-update trust`
  again in each repository you had trusted, or pass `--trust` for one run.
  
  `update` now updates a `--repo` target found as a checkout on this machine,
  where before it only surveyed it and skipped its PRs. The run works in a
  worktree under pr-update's cache directory
  (`~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/`), so the
  checkout's own working tree, index and HEAD are not touched. Every git
  command there runs with hooks off, so a hook the PR commits under a relative
  `core.hooksPath` does not run, and the run never prunes the checkout's other
  worktrees. If a target's own attempt record or lease fails, that target's PRs
  are skipped with the error, and the run goes on. Its kept-tree records and
  failed attempts go in pr-update's state directory, under the same
  `<host>/<owner>/<name>`, and with `attempts.store: git-ref` its record and
  lease are refs on that checkout's `origin`. A host that embeds the package
  chooses these places with `Ports.targetHome`.
  
  Each target now passes the trust gate before `update` runs a command in it.
  A checkout is trusted by its path: run `pr-update trust` inside it. An
  untrusted target is skipped with a reason starting `untrusted:`, and the other
  targets go on. `--trust` covers every target.
  
  The trust store has moved to `~/.local/state/osdlc/pr-update/trusted/`
  (moved by `OSDLC_ROOT`). Trust recorded by an earlier release is not carried
  over and no longer counts: run `pr-update trust` again in each repository you
  had trusted. `pr-update trust` also takes a repository as `host/owner/name`,
  such as `pr-update trust github.com/acme/api`.
  
  `--repo` is checked more strictly. Its `host/owner/name` must be a key a
  repository can be trusted by, so an owner or name longer than trust-repo
  allows, or a host that is not a host name, exits `2`. So does a name ending
  in `.git`, with a message that gives the form without it. A host's port is left out of every path and trust key:
  `--repo ghe.example:8443/acme/api` is trusted by
  `pr-update trust ghe.example/acme/api`.
  
  A kept worktree's record now names the git directory that owns it. A run
  served from another checkout of the same repository skips that PR as
  `kept elsewhere`, restack children included, unless the PR moved or
  `--discard-kept` is given; then the tree is removed through the git directory
  that owns it. A kept record is used only when its path is a folder directly in
  its repository's `worktrees/` folder. If a target's own record
  cannot be saved after a PR ran, the error is shown on that PR, as
  `recordError` in JSON and `record not saved:` in the text. An error from a
  target's own record that no PR or skip shows is listed in `update --json`'s
  new `recordErrors`, as `{ repo, error }`, and in the text as a line starting
  with `!`.
  
  Fixed: a run started from a git hook, which exports `GIT_DIR`, no longer
  acts on the hook's repository inside its own worktrees. In the project root's
  run worktree that moved the main checkout's branch. Every git call in a run
  worktree or kept tree, and every command started there (verify, resolvers,
  `lockfile_install`, a repair command or agent), now runs without `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE` and git's other repository variables. So
  does every git call in a `--repo` target, and a target's `git-ref` record and
  lease name its own repository. The project root's fetch, survey and listing
  are unchanged. So `survey` and `update` now stop with exit 2 before they
  fetch when `GIT_DIR`, `GIT_WORK_TREE` or another of these variables finds
  another repository or another top level than the directory's own, as a
  dotfiles setup's bare repository does. A git hook's own `GIT_DIR` passes.
  
  In branch mode, a target served from a checkout other than the project
  root is skipped, and the `unpushed_local` guard reads every checkout of a
  repository, not only the one the run uses.
- b175966: **Breaking:** an unattended `update --apply` (no terminal) whose GitHub
  `--repo` target has no checkout now exits 2, where it used to skip the target.
  Run `pr-update mirror disable` once to skip such targets again, or
  `pr-update mirror enable` (or pass `--mirror-dir`) to let it clone them.
  
  `update --apply` can now update a GitHub `--repo` target that has no checkout
  on your machine, from a bare clone pr-update keeps for it. It clones only with
  your consent: `--mirror-dir <dir>` on the run, `PR_UPDATE_MIRROR_DIR` in the
  environment, or `checkout: mirror` in the machine file. With none of them it
  asks once, and saves your answer in `~/.config/osdlc/pr-update/config.yaml`.
  With no terminal to ask on it exits 2 and names `--mirror-dir`,
  `PR_UPDATE_MIRROR_DIR`, `pr-update mirror enable` and `pr-update mirror
  disable`. So an unattended `update --apply` whose GitHub `--repo` target has
  no checkout now fails where it used to skip the target; `pr-update mirror
  disable` makes it skip again.
  
  New commands: `pr-update mirror enable [--mirror-dir <dir>]` writes
  `checkout: mirror`, and `pr-update mirror disable` writes `checkout: local`.
  
  Clones go to `~/.cache/osdlc/pr-update/repos/<host>/<owner>/<name>.git` by
  default. The directory must be outside every git checkout and new, empty or
  already pr-update's, and yours; on Linux and macOS no one else may write to
  it, or to the `<host>` and `<owner>` folders in it (the error names the
  `chmod go-w` that fixes it, and the ways to choose a clone directory on a
  filesystem with Unix permissions). On Windows no ownership or mode check is
  made, so keep the clone directory under your user profile, as the default is.
  A clone pr-update did not make, a symbolic link
  in its place, or one another user owns, is never used. Each clone is made with
  `gh repo clone`, gets the `gh`
  credential helper in its own config only, and keeps the `origin/<branch>`
  layout. A clone that fails part-way is removed and the target is skipped
  with the error. Each clone has a lock beside it. `update` takes the locks of
  the clones it will use before its survey, in sorted path order, lets go of a
  clone with no PR to update at once, and of the others once their worktree is
  added. `update --apply` waits up to 60 seconds for a lock and then skips the
  target as `mirror busy`; a rehearsal does not wait. A run never changes a
  clone without its lock: taking a lock back to remove a worktree, or to
  discard a kept one, it waits only when it holds no other lock. A run worktree
  it cannot get the lock for is left, with a note, for the next run in that
  clone or `pr-update mirror prune`; a kept worktree is left for another
  `--discard-kept`.
  
  A bad value or a YAML error in the machine file is reported with the file's
  path and ignored. When the file cannot take an answer (not YAML, or not a map
  of keys), `update --apply` exits 14 before it asks, and so do `mirror enable`
  and `mirror disable`.
  
  `survey` and rehearsals never clone. They use a clone that exists, fetch it
  under its lock, and otherwise report the target as not measured with a note
  naming `pr-update mirror enable`. A target on a host that is not GitHub gets
  a note and no clone. A clone is trusted by repository: `pr-update trust
  github.com/<owner>/<name>`. `survey` and `update` take `--mirror-dir`.
  
  For library hosts: a host that wants managed clones supplies its own
  `ManagedClones` as `SurveyEnv.clones`, and its own `CloneLookup` as
  `StandalonePortsOptions.clones` for `standalonePorts`' locate (a target with
  no usable checkout is reported to it as a `MissedCheckout`). `LocateTarget`
  and `RepoTarget` carry `github`, and `RepoTarget` carries `unserved`, the
  reason a target looked for has no checkout.
- 1080466: New commands: `pr-update mirror list` and `pr-update mirror prune`.
  
  `mirror list` (text or `--json`) shows each managed clone with its repository,
  size, last use and kept worktrees, and every run worktree left in pr-update's
  cache, with whether its run is still going. It takes no lock and changes
  nothing.
  
  `mirror prune` removes the worktrees of runs that are gone, at any age, through
  the checkout or clone that owns them, without a bare `git worktree prune`, so
  your own worktrees are not touched. In a clone it does this only while holding
  the clone's lock. It removes clones not used for `mirror_max_age_days`
  (default 30; at `0` none, unless `--older-than <days>` or `--all-clones` is
  given), and leftover temporary folders older than an hour. It never removes a
  clone another run holds, one with a kept worktree (unless `--discard-kept`), one
  in use by a running run, or a folder pr-update did not make, and it never
  follows a symbolic link or removes anything from a folder others can write to.
  It never waits for a lock. `--dry-run` only reports. `list` and `prune` take
  `--mirror-dir`. `prune` exits 1 when something could not be removed.
  
  A run is gone when no process has its pid, or the process with that pid
  started more than 10 minutes after the run began (a margin for clock steps),
  so a reused pid keeps no dead run's worktree. The
  cache and state directories belong to one machine and must not be shared.
  
  `update --apply` now prunes the same way when it ends, if it used a clone or
  made a run worktree in the cache, unless a signal stopped it. It notes what it
  removed, what it left for a folder someone else could write to, and the space
  freed.
  
  The folder check of the clone directory and `worktrees/` accepts a
  folder writable by its group only for a user private group (not on macOS; the
  folder's group, your primary group and your uid are one number, as under the
  umask `002` of Ubuntu, Debian and Fedora). A folder anyone can write to is
  refused, sticky bit or not. pr-update makes the folders it creates with mode
  `755` at most, whatever the umask, including the folders above each run
  worktree and each folder of kept-tree records. `survey` holds a clone's lock
  while it reads the clone (and drops what it read without the lock from a
  clone a prune removed meanwhile), and a run that finds its clone removed before it
  took the lock makes it again (`update --apply` with consent) or skips
  the target with a note.
- 21b73d0: **Breaking:** the project root's run worktrees, kept worktrees and file attempt records moved out
  of `<root>/.pr-update/` to the same places every `--repo` target already used, keyed by
  `<host>/<owner>/<name>`: run worktrees under `worktrees/` in pr-update's cache directory, and
  attempt records under `attempts/` in its state directory. A failed PR's kept worktree is no longer
  moved anywhere: it stays where it ran, a run worktree folder in `worktrees/`, on its PR's branch,
  and its record in `kept/` in the state directory names it. So a kept tree is on the filesystem it
  ran on, a PR with submodules can be kept, and a cache cleaner that empties the cache removes kept
  trees too. The project
  root now gets only git records (worktree registrations, `pr-update/*` branches and, with
  `attempts.store: git-ref`, refs on its remote). An existing `.pr-update/` is neither read, moved nor
  deleted; `update` prints one note that it is no longer used and can be deleted.
  
  **Breaking**, for library hosts: `Ports` gains a required `targetHome(target)`, asked about every
  target, the project root included (`TargetCheckout.source` can be `'root'`). It returns where
  that repository's run worktrees, kept-tree records, attempts and lease go (`TargetHome`, with
  `worktreesRoot` for the folder check). `Ports.attempts` and `Ports.lease` still win for the
  project root where set. The `attemptsDir` export is gone.
  
  **Breaking:** a kept worktree is pr-update's, whatever is in it. When its PR's head or base moves
  it is removed even if you changed or committed in it, where before that PR was skipped with
  `has local changes`; `--retry-failed`, `--discard-kept` and `mirror prune --discard-kept` remove it
  the same way. To keep its commit, push it out first with `pr-update kept push`. pr-update reads no
  worktree locks of its own: a worktree git will not remove (one locked with `git worktree lock`) is
  a failure, reported, and nothing of it is deleted by hand. The one exception is git's own
  `initializing` lock on a dead run's worktree, left by a killed `git worktree add`: that worktree is
  unlocked and removed.
  
  A worktree in `worktrees/` that no kept record names is a run worktree, so `mirror prune` removes
  one whose run is dead, with its scratch branch and any other `pr-update/` branch it is on.
- 92d6372: git's rerere is now on in `update --apply` in a managed clone, as the docs
  said it was, for one run at a time. There, its merges and rebases, and the
  commits that finish them, run with `rerere.enabled=true` and
  `rerere.autoUpdate=false` for those commands only. A resolution a resolver or
  a repair made is recorded, and the same conflict met later in the same run, at
  a later rebase stop or in a sibling PR, is replayed instead of resolved again.
  So sibling PRs that meet one conflict need one resolution, and a repair is
  called once, not once per PR. A replayed path a resolver claims is still
  rebuilt by it; any other is listed in the result's new `replayed` field, the
  text report and the merge commit's message, and `verify` is its only check. A
  path counts as replayed only where git says it used a recorded resolution; a
  binary or `-merge` conflict, which rerere never tracks, is a plain conflict.
  git prints paths unquoted, so when any conflicted path holds a newline or a
  carriage return, nothing counts as replayed. A replay that keeps our side's
  whole file is not counted either, since a binary or `-merge` conflict leaves
  the same bytes: such a path goes to a resolver, the repair or a person, so a
  sibling PR whose recorded resolution kept our side can cost a repair.
  
  The clone's `rr-cache/` lives for one run. It is emptied when the run takes
  the clone's rerere lock, before it integrates anything, which also clears what
  a killed run left; whenever a PR ends without being pushed (failed, conflict, a declined
  push, a rejected repair, an abandoned rebase or a throw); and when the run lets
  go of the lock, after its last PR in the clone. So any resolution replayed was made in this run by a PR that was pushed,
  or by the PR in flight. One run at a time holds a clone's cache, through the
  clone's rerere lock (`pr-update-rerere.lock` in the clone), taken without
  waiting: a run that cannot get it works without rerere, and a killed holder's
  lock is taken over by a run that empties the cache first. When the cache
  cannot be emptied, the run uses no rerere from then on. A rehearsal does not use rerere.
  
  Everywhere else, the project root and a located checkout included, every git
  command pr-update runs passes `rerere.enabled=false`: your own `rr-cache/` and
  rerere config are never used, and no `rr-cache/` is made there. The new
  `pr_update.rerere: false` turns it off in clones too.
- 5b933cc: Fixed: a kept worktree's record no longer decides what is deleted. Its
  records were in `.pr-update/failed/`, inside the working tree, so a repository
  could commit one that named another repository's git directory and a branch
  there, and the next `update --apply` deleted that branch. Records now live in
  pr-update's state directory, and a record is refused when its branch is not
  `pr-update/failed-<owner>-<name>-<number>`, its path is not a folder directly
  in its repository's run worktrees, its folder is a symbolic link, or
  `git worktree list` does not show a worktree at its folder, or shows it on a
  run's scratch branch. A refused record and its folder are left alone, listed
  in the new `keptRefused` output, and the PR is updated as if nothing were
  kept. A kept tree git will not remove (a locked one) is listed in the new
  `keptLeft`, its PR is skipped, and the run exits 1. Every removal of a kept
  tree, including a new keep replacing the PR's old tree, first checks the
  folders it is in.
  
  Fetching a checkout found on the machine, or a managed clone, no longer
  writes any ref but the remote's branches under `origin/*`. A checkout whose
  own `remote.origin.fetch` had a forced line into `refs/heads/` (such as
  `+refs/heads/topic:refs/heads/topic`) had that local branch overwritten,
  losing commits not yet pushed. The fetch now passes `--refmap=`.
  
  A checkout found on the machine is fetched with `--no-prune`, so a
  `fetch.prune` or `remote.origin.prune` in its config no longer deletes refs
  its own fetch lines keep under `origin/`, such as `origin/pr/*`.
  
  A managed clone is no longer used when others can write to it. A new clone
  has write for group and others taken off everything in it before it is put in
  place, so a umask of `000` or `002` no longer leaves it open. An existing
  clone whose folder or `config` others can write to, or whose `config` is a
  symbolic link, is skipped with the fix to run, as the folders above it
  already were.
  
  A restack child whose target's own attempt record fails while its new key is
  looked up is skipped with the record's error.
  
  Before taking a clone's lock, `update` checks the `<host>` and `<owner>`
  folders above it and makes the missing ones one level at a time, each under a
  folder that passed the check. A `<host>` folder that is a symbolic link no
  longer has a folder made where it points, and a folder that cannot be written
  skips the target with why, where before the run ended with `EACCES`.
  
  A kept worktree is never removed from a folder someone else can write to.
  `mirror prune --discard-kept` leaves such a tree, and its clone, with the
  folder's problem and the `chmod` that fixes it; `update` leaves it too, saying
  why in `keptRefused` or in the PR's skip. A host's `TargetHome` may give
  `worktreesRoot`, the folder of its own that holds the run worktrees, which the
  check starts from.
  
  When a prune removes a managed clone just before `survey` takes its lock, the
  clone is checked again under the lock, and one that is gone is reported
  unmeasured with a note.
  
  The pruning at the end of an `update --apply` also runs when a located
  target's run worktree was made in the cache but none of its PRs got a result,
  as when every lease was refused. The report says so in the new
  `madeTargetWorktree`.
  
  The folder check before a removal compares the cache or state directory by its
  real path, so a directory reached through a symbolic link still has every
  folder between it and the tree checked, and a tree that is not under it is
  left.
  
  A managed clone is made in a staging folder only its user can open, then
  hardened and moved into place, with git's background maintenance turned off
  in it (`maintenance.auto=false`, `gc.auto=0`), so no git process writes in it
  while it is hardened or after. The `pr-update` command takes write for group
  and others out of its umask when it starts, so it and the commands it runs
  never create a file others can write to. A host that calls `runUpdate`
  directly keeps its own umask.
  
  After each fetch of a managed clone, while it holds the clone's lock,
  pr-update runs `git maintenance run --auto` in the foreground, so a clone
  used every day is still repacked though nothing runs in the background there.

### Patch Changes

- 9135a17: The check for conflict markers a repair left, and for markers in a path rerere
  says it replayed, reads each file's `conflict-marker-size` from
  `.gitattributes` and matches markers of exactly that length, as
  `git diff --check` does. Before, it matched only 7-character markers, so a file
  with longer ones passed it. A longer run of `<` or `>`, such as a divider line,
  is still not taken for a marker. The value is read as each supported git reads
  it: git 2.48 and later take only a whole number from 1 to 2147483647, and
  earlier git takes the leading digits, so `8abc` gives 8-character markers there
  and 7-character ones from 2.48. A whole number in that range is read the same
  by both, so only markers of that length match, and a file whose size is raised
  may hold 7-character lines. Any other value matches every length either git
  could write, 7 among them.
- 2d1482d: `update --help` now says what a run without `--apply` does: it pushes, keeps
  and records nothing, but still fetches, takes clone locks, makes worktrees,
  scratch branches and commits, and runs resolvers and verify. It said that
  nothing was written. The README's exit codes now say that a `survey` whose PR
  listing failed exits with that failure's code, not 0.
- 6b6933b: A `--repo` on one port of a host is no longer served by a clone or checkout
  of another port of it. A managed clone records the host it was made for, port
  included, and serves only that one; a clone of `ghe.local:3000` leaves
  `--repo ghe.local:4000/o/n` unserved, with a note. A checkout found on this
  machine is used only when its `origin` is an `http(s)` URL on the port
  `--repo` names (none, or the scheme's own, when it names none); with a port
  named, an ssh `origin` is not used, since its port cannot say. A bare
  `owner/name` on the project root's GitHub host now takes the port of the
  root's `origin` too. Two `--repo`s of one `owner/name` on two ports of a
  host are a usage error, as on two hosts, where they used to be one target.
  
  Not yet: a `--repo` naming the project root's own repository on another port
  of its host is still taken for the project root.
- dfb3f47: A located checkout is used only when its work tree, git directory and
  `config` file belong to you and others cannot write to them, the rule the
  clone directory already follows. Its git config runs as you on every fetch
  and push, so a checkout anyone could have put in place (under `/tmp`, say) is
  skipped with a note naming the fix, and is not read by the `unpushed_local`
  guard either. Writable by the group counts too, unless the group is your
  private group, which is never so on macOS: a checkout made under umask 002 on
  macOS is now skipped until you run `chmod go-w` on what the note names.
- 43bc822: On Windows, pr-update compares and names checkouts, clones and worktrees by
  their real path with any short name expanded (`C:\Users\RUNNER~1` becomes
  `C:\Users\runneradmin`), as git reports them. A checkout reached by a short
  name was named by that short name before, so it could differ from the path
  git and the trust store gave for the same folder. On macOS the real path can
  now also take the letter case the disk has, where before it kept the case it
  was given.
- Updated dependencies [f65f8b3]
- Updated dependencies [9c11a22]
- Updated dependencies [34cba08]
- Updated dependencies [7c6766a]
- Updated dependencies [6a93ee1]
- Updated dependencies [8995b20]
- Updated dependencies [cb29609]
- Updated dependencies [e4fd2d8]
- Updated dependencies [f65f8b3]
- Updated dependencies [61ce0e1]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/cli-tool@0.23.0
  - @osdlc/command-seam@0.16.0
  - @osdlc/config-layers@0.13.0
  - @osdlc/ecosystem@0.1.0
  - @osdlc/file-lock@0.4.1
  - @osdlc/trust-repo@0.6.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/agent-call@0.15.1
  - @osdlc/agent-seat@0.10.4
  - @osdlc/code-host@0.8.8
  - @osdlc/ref-lease@0.3.9

## 0.17.2

### Patch Changes

- Updated dependencies [0b3fbfa]
- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0
  - @osdlc/config-layers@0.12.0
  - @osdlc/code-host@0.8.7

## 0.17.1

### Patch Changes

- Updated dependencies [93bba46]
- Updated dependencies [ebdb5ad]
  - @osdlc/code-host@0.8.6
  - @osdlc/typed-git@0.22.0
  - @osdlc/agent-seat@0.10.3
  - @osdlc/ref-lease@0.3.8
  - @osdlc/trust-repo@0.5.14

## 0.17.0

### Minor Changes

- 4c93afe: `pr_update.verify: detect`: a run that detects nothing is reported as a failed PR but not recorded as a failed attempt (`NothingDetectedError`, exported), and `config set pr_update.verify` and `config set pr_update.repair.mode` are command-line only, as the other command keys are.

## 0.16.0

### Minor Changes

- 3f84b08: `update` rebases with `--fork-point` when it does not know the parent's old head. A child of a PR rebased in an earlier run, without `--restack`, now leaves the parent's old commits behind when the clone's reflog still holds them, instead of replaying them onto their new versions. A fresh clone has no such reflog and rebases as before. `git.rebase(onto, { forkPoint: true })` in typed-git passes `--fork-point`.
- 8d79790: Repair with the person watching: `repair.mode: interactive` runs the repair agent's own CLI in this terminal (stdio inherited, needs a terminal), and `repair.mode: terminal` opens it in a detached tmux session through `@osdlc/agent-seat` and waits for it to end. `--repair-mode <mode>` sets it for one run. The prompt is the same, given as the first message, and after the session ends the same checks as a headless repair decide the result. A mode other than `headless` in the project file is trust-gated like `repair.agent`.

### Patch Changes

- Updated dependencies [8d79790]
- Updated dependencies [3f84b08]
  - @osdlc/agent-seat@0.10.2
  - @osdlc/typed-git@0.21.0
  - @osdlc/code-host@0.8.5
  - @osdlc/ref-lease@0.3.6
  - @osdlc/trust-repo@0.5.13

## 0.15.0

### Minor Changes

- b58c2d3: `update --apply --keep-failed` (or `pr_update.keep_failed: true`) moves the worktree of a PR that ended `conflict` or `failed` to `.pr-update/failed/<owner>-<name>-<number>/`, on a branch named for the PR, with a failed verify's log in `.pr-update-verify.log`. The result gains `keptWorktree` and the text names it. A later run skips that PR (`failed worktree kept at <path>`) until its head or base moves; `--retry-failed` and `--discard-kept` remove kept worktrees.

### Patch Changes

- Updated dependencies [a1651e3]
- Updated dependencies [1ba6088]
  - @osdlc/ref-lease@0.3.5
  - @osdlc/typed-git@0.20.0
  - @osdlc/code-host@0.8.4
  - @osdlc/trust-repo@0.5.12

## 0.14.0

### Minor Changes

- c92fac2: `on_rebase_conflict: repair` calls `repair` at a rebase stop the resolvers cannot clear, then continues the rebase, for at most `repair.max_rebase_stops` stops (default 3). Past the cap, or on a failed repair, the rebase is aborted and the PR is reported as a conflict; it never falls back to a merge. The request carries `replaying` (the commit being replayed and the base), and the prompt asks to keep that commit's intent.
- c92fac2: `pr_update.verify: detect` is an opt-in tier that runs a well-known test command found in each PR's update worktree: the configured `test_command`, else a `test` recipe or target of a justfile or Makefile, else `scripts.test` of `package.json` (run with the package manager its lockfile names), else `cargo test`, `go test ./...` or `sbt test`. The run prints which rung it used for each PR on stderr, and fails that PR's verify, not the run, when none matches. `verify: detect` in the project file is trust-gated like `test_command`. `VerifyWhich` gains `'detect'`, resolved per PR with the update worktree as `checkout`, and `detectVerifyCommand` is exported for a host's own `resolveVerifyVerbs`.

### Patch Changes

- Updated dependencies [fa8118b]
- Updated dependencies [63b5800]
- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
- Updated dependencies [6d37030]
- Updated dependencies [0297b95]
- Updated dependencies [2ee6d62]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/agent-call@0.15.0
  - @osdlc/cli-tool@0.21.0
  - @osdlc/command-seam@0.15.1
  - @osdlc/config-layers@0.11.0
  - @osdlc/typed-git@0.19.0
  - @osdlc/code-host@0.8.3
  - @osdlc/ref-lease@0.3.4
  - @osdlc/trust-repo@0.5.11

## 0.13.0

### Minor Changes

- bc341e9: `pr_update.restack: true | false` (default `false`) sets `update --restack` from the project config, so a project that always restacks need not pass the flag. `--restack` and `--no-restack` override it for one run.
- cb56f16: The update worktree now gets the repository's git submodules: with a `.gitmodules` present, `pr_update.submodules: auto` (the default; `off` disables it) runs `git submodule update --init --recursive` after each PR's checkout and again when the update moved a gitlink or changed `.gitmodules`, before `verify`, resolvers and `lockfile_install` run. A submodule that will not check out fails the PR as `submodule setup failed: <detail>` without recording a failed attempt. A conflict on a submodule pointer names the base's and the branch's commits.

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0
  - @osdlc/code-host@0.8.2
  - @osdlc/ref-lease@0.3.3
  - @osdlc/trust-repo@0.5.10

## 0.12.4

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.12.3

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0
  - @osdlc/code-host@0.8.1
  - @osdlc/ref-lease@0.3.2
  - @osdlc/trust-repo@0.5.9

## 0.12.2

### Patch Changes

- Updated dependencies [55b4303]
- Updated dependencies [621069f]
- Updated dependencies [cde222c]
  - @osdlc/cli-tool@0.19.0
  - @osdlc/code-host@0.8.0
  - @osdlc/typed-git@0.16.0
  - @osdlc/ref-lease@0.3.1
  - @osdlc/trust-repo@0.5.8

## 0.12.1

### Patch Changes

- Updated dependencies [6c329b7]
  - @osdlc/agent-call@0.14.0

## 0.12.0

### Minor Changes

- d015046: Keep the failed-attempt record and a per-branch update lease on refs at the remote. `attempts.store: git-ref` (default `file`, so nothing changes) stores one ref per repo, head and base branch under `attempts.ref_prefix` (default `refs/pr-update/`), written by compare-and-swap with `@osdlc/ref-lease` so concurrent runs keep each other's failures, and takes a lease `refs/pr-update/lock/<branch>` around each PR's update (`lease.ttl_seconds`); a PR another run is updating is skipped. New exports `refAttemptStore`, `refBranchLease` and `Ports.lease`. Records are now written as each PR finishes instead of after the whole batch, so a run killed by a timeout keeps them. The repair agents now run without `GH_TOKEN`/`GITHUB_TOKEN` in their environment, and `claude` loads no project settings, hooks or MCP servers from the PR's worktree.

### Patch Changes

- Updated dependencies [9a1d13c]
- Updated dependencies [d015046]
  - @osdlc/agent-call@0.13.0
  - @osdlc/ref-lease@0.3.0

## 0.11.0

### Minor Changes

- 5d81237: `survey` and `update` now run on `@osdlc/cli-tool`'s command model, in one tree with `config` and `trust`; the hand dispatch on the first argument is gone. Every flag, exit code and text report is unchanged, and a bare `--branch` still means the checked-out branch. What a reader sees differently:
  
  - `--json` (and `--output json`) prints the same fields with `schemaVersion: 1` and `kind` (`survey` or `update`) in front, and `update --report` writes that same document. The `{ error }` report of a run that threw is unchanged.
  - Help is generated: `pr-update <command> --help`, `--help --all` for the long form (the `--repair-agent` agents, one per line, are there now), `pr-update help` and `pr-update schema`. `pr-update` alone still lists the commands and exits 0.
  - Errors read `pr-update: <message>` with the usage line, and under `--json` also print the error document on stdout. An unexpected error is reported by the app (exit 1) rather than thrown out of `main`.
  - `--output jsonl` and `--json --output text` are refused (exit 2).
  - For an adapter: `survey` is read-only, `update` is destructive, and an `update` call that passes `trust`, `repairAgent`, `repairCommand` or `report` is command-line only.

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0
  - @osdlc/code-host@0.7.12
  - @osdlc/trust-repo@0.5.7

## 0.10.1

### Patch Changes

- Updated dependencies [20dfeb4]
  - @osdlc/agent-call@0.12.0

## 0.10.0

### Minor Changes

- cb8eafc: **Breaking:** `survey` and `update` identify every PR by repository and number, in one shape whether a run covers one repository or several (#753).
  
  - Each `update` `results` and `skipped` entry carries `repo` (`owner/name`) next to `number`.
  - Text output always names a PR `owner/name#N`, the form GitHub links, in one repository or several. The survey table's `PR` column holds it, and the separate `REPO` column is gone. The base/head cycle line names its PRs the same way.
  - `--pr` accepts `owner/name#N` as well as a bare number. A bare number still selects that PR in every repository of the run. A key names one PR of one repository, which must be in the run: a key for any other repository is a usage error (exit `2`).
  - `slug` is renamed `repo` everywhere: each survey `repos[]` entry, `RepoTarget`, and the target `SurveyEnv.codeHost` receives (`{ cwd, repo }`).
  - `update` output carries `repos`, the same entries `survey` reports, and no longer has `repoFailures`. A repository that could not be listed has `failure` set on its `repos` entry, as in `survey`.
  - Base/head cycles are listed on each `repos[]` entry as `cycles`. The top-level `cycles` is gone.
  - A `--pr` selector no surveyed PR matched is listed in the new `notFound` (`#N` or `owner/name#N`), with a `notFound` count, and is no longer a `skipped` entry. Every `skipped` entry is a surveyed PR with a `repo`.
  - `Ports.resolveVerifyVerbs` receives `repo` and `checkout` (that repository's local checkout) along with `which` and `trust`, so repositories that build differently can each get their own list. It is called once for each repository the run surveyed in a local checkout, all before the first update, so a list refused for one repository stops the run before anything is pushed. A port that ignores the new fields keeps working. A direct call must pass them.
  - New: `update --restack` (input `restack`) updates a whole stack in one run, parent first. A PR blocked only because its parent is behind is updated right after that parent, onto the head the parent just got, and a rebase replays only its own commits (`rebase --onto <parent's new head> <parent's old head>`), not its parent's old ones. A rehearsal builds each level on the one below and pushes nothing. A child goes up only onto a parent that was pushed: one held back by a conflict, a failure or a declined push is skipped with the reason. With `--pr` or `--branch`, the named PRs' stack ancestors are updated too. A restacked result carries `restackedOnto`, and every `updated` outcome records `builtOid`. See D-0002.
  - `prKey`, `parsePrKey`, `selectorLabel`, `PrSelector` and `surveyRepoSchema` are exported. `selectTargets` takes `PrSelector`s and returns `notFound` as well.
  - Fixed: in a run over several repositories, PRs were matched by number alone. A PR in a base/head cycle in one repository was dropped when another repository had a PR with that number. In branch mode, a PR with the same number in another repository was selected too, and could be given the local checkout note meant for the branch's PR. A scoped run no longer runs a full `git fetch` in a repository where nothing was selected.

### Patch Changes

- e1a5941: `pr-update update` now installs `@osdlc/command-seam`'s process-group signal forwarding. SIGINT, SIGTERM or SIGHUP while the repair agent runs kills the agent's group, starts no further repair or PR update, records no failed attempt for the interrupted run, and exits `128 + signal` (130 for SIGINT, 143 for SIGTERM). A second signal is SIGKILL. Before, an interrupted run left the spawned agent running. `survey` is unchanged. Between agent runs (git and `gh` steps, the verify command) pr-update holds no process group, so a signal there ends it as before.
- Updated dependencies [e1a5941]
- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/agent-call@0.11.0
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0
  - @osdlc/cli-tool@0.18.2
  - @osdlc/code-host@0.7.11
  - @osdlc/trust-repo@0.5.6

## 0.9.12

### Patch Changes

- Updated dependencies [65605cb]
  - @osdlc/config-layers@0.10.0
  - @osdlc/cli-tool@0.18.1
  - @osdlc/code-host@0.7.10

## 0.9.11

### Patch Changes

- 8aa9237: The merge strategy now writes the merge commit message `Merge <base> into <head>` with a body line naming the base sha, instead of git's default title that named the temporary local branch (`Merge remote-tracking branch 'origin/main' into pr-update/scratch-...`).

## 0.9.10

### Patch Changes

- Updated dependencies [3a8af1e]
- Updated dependencies [3d4a6d7]
- Updated dependencies [6422022]
  - @osdlc/agent-call@0.10.0

## 0.9.9

### Patch Changes

- a148598: Fixed: `pr-update config set` and `config unset` no longer overwrite an edit saved in an editor while they ran. They write with a compare-and-swap against the text they edited, and when the file changed in between they leave it as it is and exit 1 with code `config-conflict`.
- Updated dependencies [a148598]
- Updated dependencies [0703abd]
- Updated dependencies [2d0e130]
  - @osdlc/config-layers@0.9.0
  - @osdlc/cli-tool@0.18.0
  - @osdlc/trust-repo@0.5.5
  - @osdlc/code-host@0.7.9

## 0.9.8

### Patch Changes

- Updated dependencies [25ccd9e]
  - @osdlc/typed-git@0.13.0
  - @osdlc/code-host@0.7.8
  - @osdlc/trust-repo@0.5.4

## 0.9.7

### Patch Changes

- Updated dependencies [25c1c72]
  - @osdlc/cli-tool@0.17.0
  - @osdlc/code-host@0.7.7

## 0.9.6

### Patch Changes

- bd8a52f: When `git worktree list` fails, the unpushed-work guard's reason now says so (`could not list worktrees, so assuming unpushed work in another checkout`) instead of claiming the head branch is checked out elsewhere. The guard still applies, and the rule is still `guard:unpushed-local`. `StrategySignals` gains an optional `worktreesUnknown`.

## 0.9.5

### Patch Changes

- Updated dependencies [41439a6]
  - @osdlc/cli-tool@0.16.0

## 0.9.4

### Patch Changes

- Updated dependencies [a3ef86d]
  - @osdlc/cli-tool@0.15.0

## 0.9.3

### Patch Changes

- 9948d90: In a project that has this tool in its `node_modules`, the global command now runs the project's copy, unless a `dev link` or `<NAME>_HOME` checkout is set. Set `<NAME>_PROJECT=0` to keep the global copy.
- 79407f5: Depend on `zod` `^4.6.6` instead of exactly `4.4.3`. 4.4.3 is covered by GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating an oversized constrained collection; fixed in 4.6.6), and the exact pin made a consumer that already had a fixed `zod` install a second, vulnerable copy.
- Updated dependencies [9948d90]
- Updated dependencies [79407f5]
  - @osdlc/cli-tool@0.14.0
  - @osdlc/code-host@0.7.5

## 0.9.2

### Patch Changes

- Updated dependencies [14d4351]
- Updated dependencies [dd2265e]
  - @osdlc/cli-tool@0.13.0

## 0.9.1

### Patch Changes

- e0aaba5: `isStalePush` accepts typed-git's new `atomic-failed` rejection, and returns `false` for it.
- Updated dependencies [e0aaba5]
  - @osdlc/typed-git@0.12.0
  - @osdlc/code-host@0.7.4
  - @osdlc/trust-repo@0.5.3

## 0.9.0

### Minor Changes

- 43a4097: `pr-update dev` and `repo-cleaner dev` run the tool from a development checkout: `dev link <checkout>` makes the installed command run that checkout's source under Bun, `dev status` says which code runs, and `dev off` goes back. `PR_UPDATE_HOME` and `REPO_CLEANER_HOME` do the same for one run. `dev` is now a word for both tools: sweep a directory named `dev` with `repo-cleaner ./dev`, as with `apply`. The bin now loads `dist/bin.js`, built from the new `src/bin.ts`.

### Patch Changes

- Updated dependencies [43a4097]
  - @osdlc/cli-tool@0.12.0

## 0.8.4

### Patch Changes

- Updated dependencies [7fe7f51]
- Updated dependencies [7fe7f51]
  - @osdlc/code-host@0.7.0
  - @osdlc/typed-git@0.11.1

## 0.8.3

### Patch Changes

- ebe0e0d: A survey that cannot list the worktrees no longer reads that as "no checkout holds the branch". It used `git.soft.worktrees()`, whose `[]` on a failure cleared the unpushed-local guard and could plan a force-push over local commits. It now uses `git.try.worktrees()`, and a failed listing counts as unsafe, like refs that cannot be read: the PR gets the `guard:unpushed-local` strategy. This matters on a git older than 2.34, where typed-git's `worktrees()` now fails as `unsupported-git`. `unpushedLocalWork` and `surveyRows` take `null` for worktrees that could not be listed.
- Updated dependencies [82d9841]
- Updated dependencies [ebe0e0d]
  - @osdlc/typed-git@0.11.0
  - @osdlc/code-host@0.6.2
  - @osdlc/trust-repo@0.5.2

## 0.8.2

### Patch Changes

- bb61f10: The version `--version` prints is now stamped from package.json at build time by `cli-tool-stamp-version` instead of read from package.json at run time.
- Updated dependencies [bb61f10]
  - @osdlc/cli-tool@0.11.0

## 0.8.1

### Patch Changes

- da5e6a3: `remoteSlug` now reads a remote through `@osdlc/typed-git`'s `parseRemoteRepo`, the one remote parser typed-gh and code-host share, instead of its own composition of `parseGitUrl` and `parseRemoteUrl`. It answers the same for every remote.
- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
  - @osdlc/agent-call@0.9.0
  - @osdlc/code-host@0.6.0
  - @osdlc/command-seam@0.14.0
  - @osdlc/typed-git@0.10.0
  - @osdlc/cli-tool@0.10.1
  - @osdlc/trust-repo@0.5.1

## 0.8.0

### Minor Changes

- b835ae4: Behaviour change: `--remote` (and the `remote` input) is now the remote measured against, not only the one fetched. Drift, conflict prediction and the unpushed-work guard read `<remote>/<branch>`; before, they always read `origin/*`. With the default `origin` nothing changes. The code host is still chosen from `origin`.
  A fork PR is no longer measured against a same-named branch of this remote, and is never taken as another PR's stack parent. A PR in a base/head cycle is now reported in `skipped` instead of disappearing. With `--repo`, each repository's PRs are updated in that repository's own checkout. A verify verb's untracked output left by one PR is no longer committed into the next PR's update.
  A rejected push is now classified from typed-git's per-ref `pushPorcelain` result, not by matching stderr. `isStalePush` takes typed-git's `PushRejection` instead of a stderr string. A stale lease, a non-fast-forward merge push and a ref another writer moved, deleted or created first still read as "moved since the run started; re-run". A ref clash (`<ref>` beside `<ref>/child`) and a `.lock` file in the way, both of which used to match `cannot lock ref` and be called a race, now report as a plain push failure, because re-running fails the same way. A git 2.53+ lease race (`incorrect old value provided`, `reference does not exist`) and `remote ref updated since checkout`, which used to be a plain failure, now read as a race. Any other rejection's reason now names git's reason and the remote's message, as `push <head>: rejected (<reason>: <message>)`, instead of stderr's first line.
  Behaviour change (stricter): the default `git` and `gh` runners (also the ones handed to the code host), and the preflight check that `git`, `gh` or `curl` is installed, use only absolute `PATH` entries. A relative or empty entry is skipped, so a binary the repository ships is never run or counted as the install.
  The standalone `runVerb` and the `repair.command` runner start `sh` only from an absolute PATH entry, as the git and gh runners do.
  Behaviour change: `pr-update config` and `pr-update trust` are now `@osdlc/cli-tool`'s shared `config` and `trust` commands, as in every tool built on it. `--json`/`--output json` work on them. Differences from before:
  `config` with no subcommand lists instead of printing help, and `config --help` is the shared help. `config path` is new.
  `--layer project|local` is replaced by `--project` and `--local`. `config get` no longer takes a layer (`config explain` shows each layer's value).
  `config set` reads a value as JSON, else as the bare string, instead of as YAML: a YAML flow list or map such as `[a, b]` must be written as JSON (`'["a","b"]'`), and `~` is the string `~`.
  `config get` prints the value as JSON (`"merge"`, not `merge`). `config list` prints `key  value  (source)` with the value as JSON, and the file locations on stderr.
  `config set` prints `<file>: <key> = <value>`, and with `--dry-run` `<file>: would set <key> = <value>`; the `updated`/`created`/`unchanged` wording is gone. `config unset` prints `<file>: removed <key>` (`would remove` with `--dry-run`).
  Exit code change: a `config set` or `unset` whose result would be invalid config (a bad value, `repair.agent` beside `repair.command`) exits 2 (usage) instead of 14. Only the result is validated, so a `set` or `unset` can still repair a file that is invalid now (as before). A layer file that does not parse as YAML, or a `PR_UPDATE_CONFIG` naming a missing file, still exits 14; `config path` lists the files even then, marking a missing one. An unknown key exits 2 for `get`, `set`, `unset` and `explain` (before, it was an unclassified error, exit 1).
  Exit code change: `config unset` of a key the file does not set exits 1 instead of 0.
  `config explain` shows each layer (default, project, local) with its value and which one won, from cli-tool's explain; the description, shape, category and nested-field lines are gone.
  `trust` prints `trusted <root>` / `already trusted <root>` (no colon), and gains `--show`, `--list` and `--untrust`.
  Error lines from `survey`, `update`, an unknown command and an invalid config file have terminal control characters removed.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [fdef74f]
  - @osdlc/agent-call@0.8.0
  - @osdlc/cli-tool@0.10.0
  - @osdlc/code-host@0.5.0
  - @osdlc/command-seam@0.13.0
  - @osdlc/config-layers@0.8.0
  - @osdlc/etag-write@0.3.0
  - @osdlc/trust-repo@0.5.0
  - @osdlc/typed-git@0.9.0

## 0.7.5

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
- Updated dependencies [9616994]
  - @osdlc/cli-tool@0.9.0
  - @osdlc/command-seam@0.12.0
  - @osdlc/trust-repo@0.4.0
  - @osdlc/code-host@0.4.6
  - @osdlc/typed-git@0.8.1
  - @osdlc/config-layers@0.7.3

## 0.7.4

### Patch Changes

- Updated dependencies [1a44195]
  - @osdlc/typed-git@0.8.0
  - @osdlc/code-host@0.4.5

## 0.7.3

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0
  - @osdlc/cli-tool@0.8.1
  - @osdlc/code-host@0.4.4
  - @osdlc/typed-git@0.7.2

## 0.7.2

### Patch Changes

- Updated dependencies [910deca]
- Updated dependencies [910deca]
- Updated dependencies [910deca]
- Updated dependencies [910deca]
  - @osdlc/cli-tool@0.8.0
  - @osdlc/command-seam@0.10.0
  - @osdlc/config-layers@0.7.1
  - @osdlc/trust-repo@0.3.0
  - @osdlc/code-host@0.4.3
  - @osdlc/typed-git@0.7.1

## 0.7.1

### Patch Changes

- Updated dependencies [007d8ee]
- Updated dependencies [96b7144]
- Updated dependencies [b5aac07]
- Updated dependencies [41ef520]
  - @osdlc/cli-tool@0.7.0
  - @osdlc/config-layers@0.7.0
  - @osdlc/typed-git@0.7.0
  - @osdlc/code-host@0.4.2

## 0.7.0

### Minor Changes

- d9b0f77: `pr-update` no longer reports a broken setup as "no open PRs", and the command-line tool picks its code host from the `origin` remote (or `code_host.override`): a Forgejo remote works with `curl` and `FORGEJO_TOKEN`, a GitHub one with `gh`. Before listing anything, `survey` and `update` check that `git`, and `gh` or `curl`, are installed and that the remote can be read. A PR listing the host refuses (`gh` signed out, no network, a refused token) is an error, not an empty list. Every one of these failures is the shared classified failure from `@osdlc/typed-git`, `@osdlc/typed-gh` and `@osdlc/code-host`, printed as `pr-update: <message> <hint>` and numbered by `@osdlc/cli-tool`: `22` a missing tool, `23` the host refused or answered unusably, `24` no repository or remote, `25` unreachable or rate-limited (`21`, untrusted, is unchanged). A self-hosted remote is now read as `owner/name`. With several `--repo` targets, a repository whose PR listing fails no longer aborts the others: it is recorded on its `repos` entry (`failure`) and in `update --report` (`repoFailures`), printed, and the run exits with the first failure's code. `update --report` writes `{ "error", "failure": { "kind", "message", "hint" } }` for such a failure. Library callers that pass their own `codeHost` are unaffected, and the library default stays GitHub. `selectedCodeHostFor` is the CLI's host factory; it throws a `FailureError` when no host can be built.
- d9b0f77: **Breaking:** typed-git's plain door throws the classified failure, as typed-gh's does. A failed git call (any verb, `rawChecked`) now throws a `FailureError` whose `failure` is the `GitFailure` and whose `failure.cause` is the `CommandFailed`, where it threw the `CommandFailed` itself. The bare `CommandFailed` had only command-seam's generic `exit` kind, so a signed-out `git push` exited 1 from `runMain` instead of 23. Read `error.failure.argv` and `error.failure.cause.result` where you read `error.argv` and `error.result`.
  
  New `GitFailureKind` `tls`: `unable to access … SSL certificate problem` is no longer `remote-unreachable`. The host answered, so retrying cannot help until the system clock, the CA certificates or the remote's certificate is fixed. `@osdlc/cli-tool` numbers `tls` 23, with the other "fix it" failures; `@osdlc/pr-update` accounts for it in its exit-table check and reads a push failure through the `FailureError`'s cause.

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
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
  - @osdlc/cli-tool@0.6.0
  - @osdlc/code-host@0.4.0
  - @osdlc/command-seam@0.9.0
  - @osdlc/etag-write@0.2.1
  - @osdlc/trust-repo@0.2.2
  - @osdlc/typed-git@0.6.0
  - @osdlc/agent-call@0.7.1
  - @osdlc/config-layers@0.6.1
  - @osdlc/result@0.1.0

## 0.6.0

### Minor Changes

- 91ca330: First public release. `@osdlc/pr-update` is a standalone tool and library that brings pull-request branches up to date with their base, one PR or a whole stack. It moves here from the development repository, where it was `@sksizer/pr-update`.
  
  - `pr-update`: a CLI with a survey step (drift measured locally, conflicts predicted with `git merge-tree`, PRs read through `@osdlc/code-host`) and an update step that rebases and falls back to a merge when the rebase cannot finish.
  - A conflict ladder: `git rerere`, lockfile regeneration, configured resolvers and generators, then the repair port.
  - The repair port runs a command or a built-in headless agent preset (`claude`, `codex`, `cursor`, `pi`) through `@osdlc/agent-call`.
  - `--branch` updates the PR whose head is the checked-out (or named) branch, `--pr` picks one PR (with its stack parents), and `--report` writes the run as JSON.
  - Settings live in a `pr-update.yaml` config file, read through `@osdlc/config-layers`. Commands that come from a repository's own config run only after the repository is trusted, through `@osdlc/trust-repo`.
  - A host-neutral engine API: `runSurvey`, `runUpdate` and the `Ports` they take.
  - Depends on `@osdlc/agent-call`, `@osdlc/cli-tool`, `@osdlc/code-host`, `@osdlc/command-seam`, `@osdlc/config-layers`, `@osdlc/etag-write`, `@osdlc/trust-repo`, `@osdlc/typed-git`, `yaml` and `zod`. ESM with `.d.ts` types, for Node 22.18 or newer. Licence `MIT OR Apache-2.0`.

### Patch Changes

- @osdlc/trust-repo@0.2.1
