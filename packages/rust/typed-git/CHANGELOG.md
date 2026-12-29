# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.25.6](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.5...typed-git/v0.25.6) - 2026-12-29

### Other

- updated the following local packages: command-seam

## [0.25.5](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.4...typed-git/v0.25.5) - 2026-12-28

### Other

- updated the following local packages: command-seam

## [0.25.4](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.3...typed-git/v0.25.4) - 2026-12-24

### Other

- Merge branch 'main' into fix/typed-git-config-and-paths
- pin the CRLF reads and a rebase refused over an unmerged index
- a commit subject that reads like git's conflict words is no conflict
- read "needs merge", not the words for any unstaged change, as a conflict
- tell an apply-backend rebase that hit an untracked file from a conflict
- answers a git setting, a detached HEAD or a refused commit used to change

### Fixed

- `branches` no longer lists a detached HEAD, `(HEAD detached at …)`, as a
  branch, and gives one name per entry under `column.ui=always`. It runs
  `branch --list --no-column --format=%(refname)`.
- `log_subject`, `log`, `log_lines`, `log_oneline` and `reflog` pass
  `--no-show-signature`. Under `log.showSignature=true` gpg's words came
  before a signed commit's subject, line or sha.
- `has_staged_changes` passes `--no-relative`. Under `diff.relative=true`,
  from a directory below the root, it answered `false` when what was staged is
  outside that directory, and `revert_only`, which checks with it, then
  committed that too.
- `merge`, `rebase` and `rebase_continue` read exit 1 as a conflict only when
  git's conflict report is on stdout. A clean merge whose commit a hook
  refused, or a `rebase --continue` stopped by an unstaged change, an
  untracked file or (with `rebase.backend=apply`) an emptied commit, read as a
  conflict with no paths; each is now a failure. They run with `GIT_MERGE_VERBOSITY=2`,
  git's default, so `merge.verbosity=0` cannot hide the report.
- `rebase` no longer reports `already_up_to_date` for a commit whose subject
  says "is up to date", under `rebase.backend=apply`.
- `top_level`, `git_dir`, `git_common_dir` and `main_checkout` keep a space
  that ends a folder's name.
- A local file git may not read (`unable to access '<path>': Permission
  denied`) is an `exit` failure, no longer `remote-unreachable`.
- `read_remote` and `read_remote_with` ask for an SSH alias as the URL writes
  it. They asked for the lower-cased name, and ssh matches `Host` patterns by
  letter case, so `git@GitHub-Work:…` did not resolve.
- `cat_file_batch` reads `<sha> submodule`, git 2.51's answer for a submodule
  whose commit is not in the repository, as `Missing`, as older git answers
  it. It failed.
- `worktree_create` and `cached_checkout` hand git an absolute path. With a
  client whose directory is relative, git joined it a second time and made
  the worktree or clone in a nested folder.
- `parse_git_url` refuses a `%` escape that is not two hex digits, such as
  `%+1`, as the TypeScript twin does.
- `testing`: the fixtures run `git init` and `git clone` under their identity,
  so a `GIT_CONFIG_GLOBAL` in it keeps out `init.templateDir` too.

## [0.25.3](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.2...typed-git/v0.25.3) - 2026-12-24

### Other

- read a remote's host after the last @, in TypeScript and Rust

## [0.25.2](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.1...typed-git/v0.25.2) - 2026-12-21

### Other

- update Cargo.toml dependencies

## [0.25.1](https://github.com/osdlc/osdlc/compare/typed-git/v0.25.0...typed-git/v0.25.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.25.0] - 2026-12-08

The crate is rebuilt around a client, `Git`, and its 0.4 free functions are
removed. The version jumps from 0.4 to 0.25 so the crate shares its
major.minor with its TypeScript twin, `@osdlc/typed-git`: one version number
means the same functional level in both. From here the crate follows the
twin's minor.

### Changed

- `Git`, a client bound to a directory, runs every verb from a verb table
  through a command-seam `CommandRunner`, so a test passes a fake and a host
  sets the environment, `-c` settings, timeout, output cap and process group
  once (`with_*`), or per call (`CallOptions`, `with_call`). Each verb
  declares which exit codes mean "not there": those are an answer
  (`Ok(None)`, `Ok(vec![])`, `Ok(false)`), every other failure is a
  `GitFailure`, and a run that timed out, was killed or was cut short is a
  failure whatever its exit code. `raw` and `raw_checked` run any other
  command.
- git is found on the absolute entries of `PATH` only (`AbsolutePathRunner`,
  the default runner), as the twin finds it: a relative or empty entry is
  skipped, so a checkout cannot plant its own `git`. The 0.4 functions found
  it on the whole `PATH`.
- Failures are classified. `GitFailure::kind()` is a `GitFailureKind`:
  command-seam's kinds (`not-installed`, `not-executable`, `bad-cwd`,
  `timeout`, `output-cap`, `signal`, `aborted`, `spawn`, `exit`,
  `output-incomplete`), git's own reading of its message (`not-a-repo`,
  `no-remote`, `remote-unreachable`, `not-authenticated`, `not-found`,
  `tls`), `unsupported-git` for a git older than a verb needs, and `refused`
  for an argument refused before git runs. `as_str()` spells each as the
  twin does. A failure carries the argv, exit code or signal, a one-line
  message, a hint, git's stderr as `detail` and the `CommandResult`.
  `classify_git_failure` reads a failure of your own git call the same way,
  and `SoftResult::soft()` folds a git failure into the absence value.
- The crate no longer depends on `which` or `log`.

### Added

- Repository and refs: `top_level`, `git_dir`, `git_common_dir`,
  `main_checkout`, `git_path`, `git_paths`, `rev_parse`, `resolve_ref`,
  `has_history`, `head_ref`, `symbolic_ref`, `current_branch`, `branches`,
  `branch_exists`, `object_exists`.
- Config: `config_get`, `config_get_all`, `config_get_bool`,
  `config_get_regexp`, `config_set`, `config_add`, `config_unset_all`,
  `config_remove_section`, by `ConfigScope`.
- Status and the index: `status_report` (porcelain v2: branch, upstream,
  ahead/behind and each path's staged, unstaged, untracked and unmerged
  state together), `status_porcelain`, `status_entries`, `is_dirty`,
  `has_staged_changes`, `repo_state`, `check_ignore`, `check_ignore_verbose`,
  `check_attr`, `ls_files`, `ls_files_tagged`, `ls_files_unmerged`,
  `submodules`, `add`, `rm_cached`, `restore`, `checkout_index`, `clean`,
  `reset_hard`, `reset_merge`, `checkout`, `checkout_side`.
- History and diffs: `log`, `log_lines`, `log_oneline`, `rev_list_count`
  (with positive and negative ref sets, `RefSets`), `reflog`, `log_subject`,
  `show_at_rev`, `show_at_rev_checked`, `merge_base`,
  `merge_base_independent`, `merge_base_octopus`, `is_ancestor`,
  `ahead_behind`, `cherry`, `commit_paths`, `short_sha`, `grep`,
  `diff_text`, `diff_added_file`, `diff_no_index`, `diff_name_only`,
  `diff_name_status`, `diff_stat`, `diff_check`, `diff_tree`,
  `diff_tree_numstat`.
- Writes and integration: `commit` (`CommitMessage` from a subject, a body, a
  file or stdin), `commit_only`, `revert`, `revert_abort`, `revert_quit`,
  `revert_only` (which refuses when anything is staged or an operation is
  under way, commits the whole index, and rolls back with `reset --merge HEAD`
  only after a conflict or a failed commit), `delete_branch`, `merge`,
  `merge_abort`, `rebase`, `rebase_abort`, `rebase_continue` (a conflict is a
  value, `Conflict`, with the paths and those rerere replayed), `gc`,
  `maintenance_run`.
- Worktrees: `worktrees`, `worktree_add` (with `hooks_path` for the add
  alone), `worktree_remove`, `worktree_move`, `worktree_lock`,
  `worktree_unlock`, `worktree_prune` (reading git's lines from stdout, as
  git 2.34 prints them, and stderr, as 2.35 and later do; with `strict`,
  which fails on a line it cannot read and names it in
  `GitFailure::unreadable`), `worktree_create`, `worktree_is_healthy`,
  `worktree_discard`.
- Objects and refs without a checkout: `for_each_ref`, `refs`, `ls_tree`,
  `cat_file_batch`, `cat_file_batch_chunks`, `file_bytes_at`,
  `object_format`, `hash_object`, `hash_object_file`, `mktree` (refusing an
  entry `git fsck --strict` would report), `commit_tree`, `read_tree`,
  `write_tree`, `update_ref` (compare-and-swap only), `delete_ref`,
  `merge_tree`.
- Remotes and transport: `remotes`, `remotes_with_urls`, `remote_get_url`,
  `remote_get_urls`, `remote_head`, `remote_owner_repo`, `ls_remote`,
  `fetch`, `fetch_many`, `init`, `clone_repo`, `pull`, `push` (one result per
  ref: a rejected ref is a value, its `PushRejection` read from git's reason
  and documented by `info()`), `remote_add`, `remote_set_head`,
  `remote_set_branches`, `upstream_of_head`, `push_upstream`, and the cache
  checkout, `clone_at_ref`, `refresh_to_ref` and `cached_checkout`.
- Submodules: `submodule_update` (with the `file` and `ext` transports
  refused), `submodule_sync`.
- git versions: `version()`, probed once per runner; `GitVersion`,
  `parse_git_version`, `GIT_FLOOR` (git 2.34), `GitFeature` and
  `git_supports`. A verb that needs a newer git runs its older form or fails
  with `unsupported-git`. `git_install` answers where `git` is and which
  version, or `None`.
- Without running git: `parse_git_url` (read as npm's `hosted-git-info`
  reads it), `parse_remote_repo`, `parse_remote_url`, `git_ssh_url`,
  `parse_repo_ref`, `is_ssh_remote`, `read_remote` and `read_remote_with`
  (an SSH alias resolved through `ssh -G`), `same_repo`; `checkout_root`,
  `discover_checkouts`, `scan_for_checkouts` and `resolve_git_dirs`, which
  read checkouts from the filesystem.
- Environment: `git_config_env`, `hooks_off_env` and
  `WithoutRepositoryVars`, which drops a hook's `GIT_DIR` and the other
  `REPOSITORY_VARS` from each call.
- `testing` (a cargo feature): `make_git_fixture`,
  `make_origin_and_checkout` and `make_bare_and_worker` make throwaway
  repositories under a pinned identity.

### Fixed

- Every verb that hands revisions to a git command that also takes paths
  (`diff`, `diff-tree`, `log`, `rev-list`, `show`, `reset`, `checkout`) ends them with
  `--`, also when no path follows, so a branch named like a folder in the
  tree is read as the branch instead of failing as "both revision and
  filename", and a name that is only a file fails rather than being read as
  a path. In 0.4 only `diff_name_status` and `diff_text` did.

### Removed

Every 0.4 free function, with what replaces it. Each takes the repository
from the client: `Git::new(repo).x(…)`.

- `cmd::git()` and `cmd::GitCommand` (also at the crate root): `Git::raw` (the `CommandResult`) and
  `Git::raw_checked` (fails on any non-zero exit). `run`'s trimmed text is
  `raw_checked(args)?.stdout_lossy().trim()`, `run_raw` is `raw`, `check` is
  `raw(args).exit_code() == Some(0)`; `env`, `env_remove` and `envs` are
  `with_env`, `with_env_removed` and `with_envs`, or `CallOptions` per call.
  For stdin, use the verb that feeds it (`hash_object`, `commit` with
  `CommitMessage::stdin`, `check_ignore`, `mktree`) or a command-seam runner.
- `error::GitError` (also at the crate root): `GitFailure`. `NotAvailable` is the `not-installed`
  kind, `Exec` is `spawn`, `Command` is `exit` or the git kind its message
  reads as, with the argv and git's stderr as `detail`.
- `query::head_sha`: `resolve_ref("HEAD")` (`None` before the first commit).
  `query::resolve_commit(rev)`: `resolve_ref(&format!("{rev}^{{commit}}"))`.
- `query::current_branch`: `head_ref()` (`"HEAD"` when detached), or
  `current_branch()` (`None` when detached).
- `query::is_repo`: `top_level()?.is_some()`. `query::has_valid_head`:
  `has_history()`. `query::branch_exists`: `branch_exists`.
- `query::is_clean`: `!is_dirty(&[])?`. `query::status_short`:
  `status_porcelain(&[])`.
- `query::status_report` and `query::status_report_of(paths)`:
  `status_report(&StatusReportOptions::new())`, with `.paths(…)`.
  `query::StatusReport` is the crate's `StatusReport`; `query::StatusEntry`
  is `PathStatus`; `query::FileState` is read from `PathStatus` (`staged`
  and `unstaged` as `StatusChange`, `untracked`, `unmerged`).
- `query::RepoState` and `query::repo_state`: `RepoState` and `repo_state()`.
- `query::git_path`: `git_path(name)`. `query::commit_paths`:
  `commit_paths(rev)`. `query::config_value`: `config_get(key, None)`.
  `query::commit_subject`: `log_subject(rev)`. `query::short_sha`:
  `short_sha(rev, None)`.
- `query::file_at(repo, rev, path)`: `file_bytes_at(rev, path)`, which reads
  the path from the repository root (`./path` for one relative to the cwd).
- `query::diff_stat(from, to)`:
  `diff_stat(&DiffStatOptions::new().range_args([from, to]))`.
  `query::log_oneline(range, max)` (`<short sha> <subject>` lines):
  `log_oneline(&LogOptions::new().range(range).max_count(max))`.
- `diff::diff_name_status`, `diff::diff_text` and `diff::merge_base`: the
  methods of the same names. `diff::DiffNameStatusOptions` and
  `diff::DiffTextOptions`: the crate's own, whose setters take a `bool`
  (`cached(true)`, `staged(true)`, `binary(true)`, `no_renames(true)`,
  `find_renames(true)`); `between(a, b)` is `range(format!("{a}..{b}"))`.
  `diff::Change` is `DiffEntry` (the status token, with `kind()` and
  `score()`), and `diff::ChangeKind` is `DiffEntryKind`.
- `commit::commit_only`: `commit_only(paths, message, author)`.
  `commit::revert_only`: `revert_only(rev, message, author)`, `None` for a
  commit that changed no file or whose revert changes nothing. It now refuses
  when anything is staged and commits the whole index, where 0.4 committed
  only the commit's paths. It also refuses while a merge, cherry-pick, revert,
  rebase or `git am` is under way or a multi-commit sequence has stopped, and
  commits with `--allow-empty`, so git 2.34 under `diff.ignoreSubmodules=all`
  commits a submodule-only revert. When a rollback's `reset --merge` fails, it
  leaves the revert and returns the reset's failure, with its real exit code
  and a message that names both steps: restore the files it names
  (`git restore <path>`), then run `git revert --abort`.
  `commit::upstream_of_head`: `upstream_of_head()`, an `Option<Upstream>`.
  `commit::push_upstream`: `push_upstream(&PushOptions::new())`, an
  `Option<PushReport>` in which a rejected ref is a value.
- `commit::commit_all`: `add(&[], &AddOptions::new().all(true))`, `commit`,
  then `resolve_ref("HEAD")`. `commit::add_intent`: `add` with
  `intent_to_add(true)` on
  `with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))`.
- `clone::clone`: `clone_at_ref`. `clone::refresh`: `refresh_to_ref`.
  `clone::checkout`: `cached_checkout`, and `clone::Checkout` is
  `CachedCheckout`.
- `worktree::create`: `worktree_create(base, branch, id, hooks_path)`.
  `worktree::is_healthy`: `worktree_is_healthy`. `worktree::remove`:
  `worktree_discard`.
- `object::cat_file_batch` and `object::cat_file_batch_chunks`: the methods
  of the same names; `object::CatFileEntry` and `object::CatFileBatchOptions`
  are at the crate root; `object::NamedEntry` is `(String, CatFileEntry)`.
- `info::get`: `git_install(&GitInstallOptions::new())`, `None` when there
  is no git. `info::available`: `.is_some()` on it; `info::path`: its
  `path`. `info::GitInfo` is `GitInstall`, and `info::Version` is
  `GitVersion`.

## [0.4.4](https://github.com/osdlc/osdlc/compare/typed-git/v0.4.3...typed-git/v0.4.4) - 2026-12-06

### Other

- raise the log floor to 0.4.21

## [0.4.3](https://github.com/osdlc/osdlc/compare/typed-git/v0.4.2...typed-git/v0.4.3) - 2026-11-24

### Other

- pin diff.interHunkContext and GIT_DIFF_OPTS on the diff verbs

### Added

- `cmd`: `GitCommand::env_remove` removes a variable from the git
  subprocess's environment.

### Fixed

- `diff`: `diff_text` passes `--inter-hunk-context=0` and removes
  `GIT_DIFF_OPTS` from git's environment, so `diff.interHunkContext` and a
  `-u<n>` in `GIT_DIFF_OPTS` no longer change the lines of context, and
  `context(0)` gives the changed lines alone. The docs list every setting that
  still changes the text, and say that `find_renames()` also overrides
  `diff.renames=copies`.

## [0.4.2](https://github.com/osdlc/osdlc/compare/typed-git/v0.4.1...typed-git/v0.4.2) - 2026-11-21

### Other

- a context option and opt-in rename detection on the diff verbs ([#917](https://github.com/osdlc/osdlc/pull/917))

### Added

- `diff`: `DiffTextOptions::context` (`--unified=<n>`, default 3) and
  `DiffTextOptions::find_renames` (`-M`, off by default, so `diff.renames`
  still applies).
- `object`: `cat_file_batch` and `cat_file_batch_chunks` read many objects
  byte for byte through `git cat-file --batch`, with a size cap
  (`CatFileBatchOptions::max_bytes`) and groups of about `chunk_bytes`.

## [0.4.1](https://github.com/osdlc/osdlc/compare/typed-git/v0.4.0...typed-git/v0.4.1) - 2026-11-17

### Added

- *(typed-git)* diff_name_status, diff_text and merge_base ([#855](https://github.com/osdlc/osdlc/pull/855))

### Added

- `diff`: `diff_name_status` (changed paths with their status, and the old
  path of a rename or copy, for a range, the index or the working tree),
  `diff_text` (the unified diff, optionally staged, with `--binary`, limited
  to paths) and `merge_base` (`None` for unrelated histories), with the
  `Change`, `ChangeKind`, `DiffNameStatusOptions` and `DiffTextOptions`
  types. `diff_text` always passes `--no-color`, `--no-ext-diff`,
  `--no-textconv`, `--src-prefix=a/`, `--dst-prefix=b/`, `--no-relative`,
  `--submodule=short` and `--unified=3`, so the text is a plain unified diff
  with three lines of context under the user's colour, external diff,
  textconv, prefix, `diff.relative`, `diff.submodule` and `diff.context`
  settings. `diff.renames`, `diff.ignoreSubmodules`, `diff.algorithm` and the
  `GIT_DIFF_OPTS` environment variable still apply. `diff_name_status` passes
  `--no-relative`, and `--no-color` as a guard. Both pass `--` after the
  revision, so git never reads it as a path, and both read their paths as git
  pathspecs, so `*.md` is a glob. `merge_base` runs git with `LC_ALL=C`,
  because it reads git's `error:` and `fatal:` words.

## [0.4.0] - 2026-10-27

The first public release. `typed-git` is a typed Rust layer over the `git`
command line. It reads repository facts, makes commits and reverts limited to
named paths, pushes to the tracked branch, clones and refreshes a cache
checkout, manages linked worktrees, and has a command builder for anything the
typed functions do not cover.

The crate merges two earlier crates, `easy-git` (the typed functions) and
`fluent-git` (the command builder). Neither was published.

One version number means the same functional level in this crate and in the
TypeScript `@osdlc/typed-git`. The TypeScript package is at 0.5.0, so this
crate is behind. A later release closes the gap and takes the TypeScript
version number.

### Added

- `query`: `head_sha`, `current_branch`, `is_repo`, `has_valid_head`,
  `is_clean`, `branch_exists`, `diff_stat`, `log_oneline`, `status_short`,
  `repo_state`, `git_path`, `commit_paths`, `config_value`, `commit_subject`,
  `resolve_commit`, `file_at`, `short_sha`, and `status_report` and
  `status_report_of`, which return a parsed `StatusReport`.
- `commit`: `commit_only` (named paths only), `add_intent`, `commit_all`,
  `revert_only`, `upstream_of_head` and `push_upstream`.
- `clone`: `clone`, `refresh` and `checkout`, which returns a `Checkout`.
- `worktree`: `create`, `is_healthy` and `remove`.
- `info`: `available`, `path` and `get`, with the `GitInfo` and `Version`
  types.
- `cmd`: `git()` and `GitCommand`, with `dir`, `arg`, `args`, `env`, `envs`,
  `stdin`, `run`, `run_raw` and `check`. `git`, `GitCommand` and `GitError`
  are also at the crate root.
- `GitError`, the one error type, with the variants `NotAvailable`, `Exec`
  and `Command`.
- Doc-tests on every module and an `examples/status.rs` program.

### Changed (from the earlier crates)

- `worktree::create` takes the base directory as a parameter:
  `create(repo, base, branch, id)`. A relative base is read from the
  repository root. The earlier crate used a fixed folder.
- `GitError`, `FileState`, `RepoState`, `StatusEntry`, `StatusReport`,
  `Checkout`, `GitInfo` and `Version` are `#[non_exhaustive]`.
- `clone`, `refresh` and `checkout` refuse a URL or reference that begins
  with `-`, and `clone` passes the URL after `--`.
- `Version` moved from `fluent-git`'s builder module to `info`.

### Removed (from the earlier crates)

- The chained worktree builder of `fluent-git` (`builder::repo`, `Repo`, the
  worktree `Add` and `Remove` builders) and `builder::version`. The
  `worktree` functions and `info::get` cover the same ground.
- `GitError::NotARepo`, which nothing returned.

## History before the first public release

These versions were never published. They are rebuilt from the git history of
the two earlier crates.

### [0.1.9] - 2026-10-10 (unpublished)

#### Added

- `GitCommand::stdin`, written on another thread so a large input cannot
  deadlock the child.

### [0.1.8] - 2026-10-07 (unpublished)

#### Added

- `status_report_of` (status limited to given paths) and `file_at` (a file's
  bytes at a revision).

### [0.1.7] - 2026-10-04 (unpublished)

#### Added

- `add_intent` (intent-to-add for paths).

### [0.1.6] - 2026-09-30 (unpublished)

#### Added

- `commit_all` and `config_value`.

### [0.1.5] - 2026-09-30 (unpublished)

#### Added

- The `commit` module: `commit_only`, `revert_only`, `upstream_of_head` and
  `push_upstream`.
- `repo_state`, `git_path`, `commit_paths`, `commit_subject`, `resolve_commit`
  and `short_sha`.

### [0.1.4] - 2026-09-28 (unpublished)

#### Added

- `status_report` returning a `StatusReport` of `StatusEntry` and `FileState`.

### [0.1.3] - 2026-09-10 (unpublished)

#### Added

- The `clone` module: `clone`, `refresh`, `checkout` and the `Checkout` type.

### [0.1.2] - 2026-08-26 (unpublished)

#### Fixed

- Parsing `git --version` no longer panics on unexpected output.

### [0.1.1] - 2026-08-08 (unpublished)

#### Added

- Typed queries and worktree functions: the `query` and `worktree` modules,
  with `git`, `GitCommand` and `GitError` re-exported at the crate root.

### [0.1.0] - 2026-08-07 (unpublished)

#### Added

- The command builder (`git()`, `GitCommand`), `GitError`, the `info` module
  (`path`, `available`, `get`) and a chained builder for worktrees.
