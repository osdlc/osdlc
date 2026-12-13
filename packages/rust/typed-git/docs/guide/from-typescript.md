---
title: From the TypeScript twin
description: How each part of @osdlc/typed-git maps to the Rust crate, and the differences that come from each language's idiom.
---

`typed-git` and [`@osdlc/typed-git`](../../../../ts/typed-git/README.md) share
one version line: the same minor means the same behaviour. The Rust crate
says it in Rust's idiom. This page maps one to the other.

## The client

| TypeScript | Rust |
|---|---|
| `new Git(cwd)` | `Git::new(cwd)` |
| `new Git(cwd, { runner })` | `.with_runner(Arc::new(runner))` |
| `{ gitDir, workTree }` | `.with_git_dir(path)`, `.with_work_tree(path)` |
| `{ env: { K: 'v' } }` | `.with_env("K", "v")` or `.with_envs(pairs)` |
| `{ gitVersion: '2.45.0' }` | `.with_git_version("2.45.0".parse()?)` |
| `{ bytesRunner }` | none: the runner keeps bytes (see [Raw calls](#raw-calls)) |
| `git.at(dir)` | `git.at(dir)` |
| a call's last argument, `{ env, timeoutMs, maxOutputBytes }` | `git.with_call(&CallOptions::new().env(…).timeout(…)).verb(…)` |
| `git.configGet(key, { scope: 'local' })` | `git.config_get(key, Some(ConfigScope::Local))` |

The Rust client also takes, on the client or per call, what the twin's
client does not: `-c` settings (`with_config`, `CallOptions::config`),
environment removal (`with_env_removed`), and command-seam's process group
and kill grace. A client-level timeout or output cap is the default for every
call; a `CallOptions` value replaces it. Both clients cap each output stream
at 256 MiB when nothing sets a cap, and neither has a default timeout.

A verb with one optional argument takes an `Option` (`branches(None)`); a
verb with two or more takes a `<Method>Options` struct built with `new()` and
setters. Per-call concerns are never verb parameters: they go through
`with_call`, which lays a `CallOptions` over the client's settings
(environment and `-c` entries added, limits replaced) and returns a client.

## Results and failures

| TypeScript | Rust |
|---|---|
| `git.x()` returns `T` or throws a `FailureError` | `git.x()` returns `Result<T, GitFailure>` |
| `git.try.x()` returns `{ ok, value } \| { ok: false, failure }` | the same `git.x()`: Rust's `Result` is already the `try` form |
| `git.soft.x()` | `git.x().soft()` (`SoftResult`), or `.unwrap_or_default()` |
| a declared absence: `null`, `[]`, `false` | `Ok(None)`, `Ok(vec![])`, `Ok(false)` |
| `failure.kind === 'not-a-repo'` | `failure.kind() == GitFailureKind::NotARepo`; `kind().as_str()` is `"not-a-repo"` |
| a `TypeError` from an argument guard (`positional`, `configKey`) | `Err` with `GitFailureKind::Refused`, before git runs |
| `classifyGitFailure(commandFailed)` | `classify_git_failure(&command_failed)` |
| `UnsupportedGit` on the failure | `failure.unsupported()` |

`soft` folds every git failure into the verb's absence value, as the twin's
does, and keeps a `Refused` failure as an error, as the twin lets its
`TypeError` through. `unwrap_or_default()` folds that too. Booleans need the
twin's care: a `false` from `soft` also means "could not ask", so do not base
a destructive action on one.

`soft()` works on any `Result` whose value is an `Option`, a `Vec` or a
`bool`. The twin limits `git.soft` to the verbs in its `SOFT_TABLE`, which
leaves mutations out; in Rust, call `soft()` only on queries.

The failure kinds are the twin's, plus two: `output-incomplete`, a
command-seam kind for a run whose output could not all be read, and
`refused`.

## Writes, merges, worktrees and submodules

| TypeScript | Rust |
|---|---|
| `commit({ message, body, allowEmpty, amend, noVerify, signoff, paths })` | `commit(&CommitMessage::subject_and_body(m, b), &CommitOptions::new().allow_empty(true).amend(true).no_verify(true).signoff(true).paths(paths))` |
| `commit({ messageFile })`, `commit({ messageStdin })` | `commit(&CommitMessage::file(path), …)`, `commit(&CommitMessage::stdin(text), …)` |
| `commit({ paths: [] })` throws `TypeError` | `Err` with `GitFailureKind::Refused` |
| `configSet(key, value, { scope: 'global' })` | `config_set(key, value, Some(ConfigScope::Global))` |
| `configRemoveSection(name)` | `config_remove_section(name)` |
| `deleteBranch(name, { force: true })` | `delete_branch(name, true)` |
| `gc({ auto, aggressive, prune: 'now', quiet })`, `gc({ prune: false })` | `gc(&GcOptions::new().auto(true).aggressive(true).prune("now").quiet(true))`, `gc(&GcOptions::new().no_prune())` |
| `merge(ref, { noFf, noCommit, ffOnly, message })` | `merge(name, &MergeOptions::new().no_ff(true).no_commit(true).ff_only(true).message(m))` |
| `mergeAbort()`, `rebaseAbort()`, `rebaseContinue()` | `merge_abort()`, `rebase_abort()`, `rebase_continue()` |
| `rebase(onto, { autostash, upstream, forkPoint })` | `rebase(onto, &RebaseOptions::new().autostash(true).upstream(u).fork_point(true))` |
| `{ status: 'clean', fastForward, alreadyUpToDate }` | `MergeOutcome::Clean { fast_forward, already_up_to_date }` (`RebaseOutcome::Clean { already_up_to_date }`) |
| `{ status: 'conflict', conflicts, rerereReplayed? }` | `MergeOutcome::Conflict(IntegrationConflict { conflicts, rerere_replayed, .. })`; `rerere_replayed` is empty where the twin leaves the key out |
| `worktreeAdd(path, { branch, resetBranch, startPoint, detach })` | `worktree_add(path, &WorktreeAddOptions::new().branch(b).reset_branch(true).start_point(s).detach(true))` |
| `worktreeAdd(path, opts)` with `core.hooksPath` set through the call's `env` (`gitConfigEnv`) | `WorktreeAddOptions::hooks_path(dir)` (Rust only), or `with_call(&CallOptions::new().config("core.hooksPath", dir))` |
| `worktreeRemove(path, { force })`, `worktreeMove(from, to, { force })` | `worktree_remove(path, force)`, `worktree_move(from, to, force)` |
| `worktreeLock(path, { reason })`, `worktreeUnlock(path)` | `worktree_lock(path, Some(reason))`, `worktree_unlock(path)` |
| `worktreePrune({ dryRun, expire, strict })` → `PrunedWorktree[]` | `worktree_prune(&WorktreePruneOptions::new().dry_run(true).expire(t).strict(true))` → `Vec<PrunedWorktree>`; `strict` fails as unreadable on a line it cannot read, as the twin throws; `GitFailure::unreadable()` is the twin's `failure.unreadable` |
| `worktreeCreate(base, branch, id, { hooksPath })` | `worktree_create(base, branch, id, Some(hooks))` |
| `worktreeIsHealthy(path)`, `worktreeDiscard(path)` | `worktree_is_healthy(path)`, `worktree_discard(path)` |
| `submoduleUpdate()`, `submoduleSync({ recursive, quiet, paths })` | `submodule_update()`, `submodule_sync(&SubmoduleSyncOptions::new().recursive(true))` |
| `commit({ author })` | `CommitOptions::author(a)` |
| `commitOnly(paths, message, { author })` → sha | `commit_only(paths, message, Some(author))` → sha |
| `revertOnly(rev, message, { author })` → `string \| null` | `revert_only(rev, message, Some(author))` → `Option<String>` |
| `revert(rev, { noCommit, mainline })`, `revertAbort()`, `revertQuit()` | `revert(rev, &RevertOptions::new().no_commit(true).mainline(1))`, `revert_abort()`, `revert_quit()` |
| `configAdd(key, value, { scope })`, `configUnsetAll(key, { scope })` | `config_add(key, value, scope)`, `config_unset_all(key, scope)` |
| `maintenanceRun({ tasks, auto, quiet })` | `maintenance_run(&MaintenanceRunOptions::new().tasks(t).auto(true).quiet(true))` |

Paths are `impl AsRef<Path>` (`PathBuf` in options), refused when they start
with `-` as the twin's string paths are. `worktree_create`,
`worktree_is_healthy` and `worktree_discard` read a relative path from the
client's directory, as the twin reads it from `cwd`.

## Raw calls

`git.raw(args)` returns a command-seam `CommandResult`, whose `stdout` and
`stderr` are bytes, so it is also the twin's `rawBytes`; use
`result.stdout_lossy()` for text. `raw_checked` is `rawChecked` and
`rawBytesChecked`. Both add the client's `-c` settings and
`--git-dir`/`--work-tree` in front of `args`, as the twin's do.

## Diff, log and history

The verbs keep the twin's names in snake_case, and an option bag becomes a
`<Method>Options` struct with a setter per field (`{ cached: true }` is
`.cached(true)`). Repository-relative paths are `PathBuf` in git's spelling.

| TypeScript | Rust |
|---|---|
| `showAtRev(rev, path)`, `showAtRevChecked(rev, path)` | `show_at_rev(rev, path)`, `show_at_rev_checked(rev, path)` |
| `mergeBase(a, b)`, `isAncestor(a, b)` | `merge_base(a, b)`, `is_ancestor(a, b)` |
| `aheadBehind(base, tip)` → `{ ahead, behind }` | `ahead_behind(base, tip)` → `AheadBehind { ahead, behind }` |
| `cherry(upstream, head?)` → `CherryEntry[]` | `cherry(upstream, Option<&str>)` → `Vec<CherryEntry>` |
| `log({ rev, range, format, maxCount, … })` | `log(&LogOptions::new().rev(…).range(…).format(…).max_count(n))` |
| `logLines(opts)`, `logSubject(ref)` | `log_lines(&opts)`, `log_subject(rev)` |
| `refSets: { branches: true }` | `.ref_sets(RefSets::new().all_branches())`: starting points after `rev` and `range`, before `--not` |
| `notRefs: [...]`, `notRefSets: { remotes: true, branches: 'x', glob: [...] }` | `.not_refs([...])`, `.not_ref_sets(RefSets::new().all_remotes().branches_matching("x").glob(…))` |
| `diffText(rev?, { staged, binary, context, findRenames, paths })` | `diff_text(Option<&str>, &DiffTextOptions)`; `context` is a `u32`, so a bad value cannot be passed |
| `diffAddedFile(path, { context })` | `diff_added_file(path, Option<u32>)` |
| `diffNoIndex(a, b, { context, binary, findRenames, stat, numstat })` | `diff_no_index(a, b, &DiffNoIndexOptions::new().context(n).numstat(true))`; the same argv, and the same refusals (a `TypeError` there, `Refused` here) |
| `diffNameOnly({ cached, diffFilter, rangeArgs, paths })` → `string[]` | `diff_name_only(&DiffNameOnlyOptions)` → `Vec<PathBuf>` |
| `diffNameStatus({ cached, range, noRenames, paths })` → `DiffEntry[]` | `diff_name_status(&DiffNameStatusOptions)` → `Vec<DiffEntry>`; `from` is an `Option` |
| `diffStat({ rangeArgs, paths })`, `diffCheck({ paths })` | `diff_stat(&DiffStatOptions)`, `diff_check(&DiffCheckOptions)` → `DiffCheckResult` |
| `diffTree(rev, opts)`, `diffTreeNumstat(rev, opts)` | `diff_tree(rev, &DiffTreeOptions)`, `diff_tree_numstat(rev, &DiffTreeOptions)`; counts are `Option<u64>` |
| `grep(pattern, { extendedRegexp, lineNumber, noColor, rev, paths })` | `grep(pattern, &GrepOptions::new().rev(r))` |
| `log({ patch, context })` | `log(&LogOptions::new().patch(true).context(n))` |
| `logOneline(opts)` | `log_oneline(&opts)` |
| `revListCount({ rev, range, refSets, notRefs, notRefSets, paths })` | `rev_list_count(&RevSelection::new().range(r))`; both need a rev, a range or a ref set, and read the count as digits only |
| `reflog(ref, { maxCount })` → `ReflogEntry[]` | `reflog(ref, &ReflogOptions::new().max_count(n))` → `Vec<ReflogEntry>` |
| `mergeBaseIndependent(revs)`, `mergeBaseOctopus(revs)` | `merge_base_independent(&revs)`, `merge_base_octopus(&revs)` |
| `commitPaths(rev)` | `commit_paths(rev)` → `Vec<PathBuf>` |
| `shortSha(rev, { length })` → `string \| null` | `short_sha(rev, Some(n))` → `Option<String>` |
| `diffNameOnly({ noRenames, renameThreshold })`, `diffNameStatus({ …, ignoreSubmodules })` | `.no_renames(true)`, `.rename_threshold(n)`, `.ignore_submodules(DiffIgnoreSubmodules::All)` |

`LogOptions` holds a `RevSelection` (rev, range, `ref_sets`, `not_refs`,
`not_ref_sets`, paths), the part `rev_list_count` shares, as the twin's `LogOptions` extends
`RevSelection`. Both twins pin rename detection on the diff name verbs
(`--find-renames` unless told otherwise), run `merge_base` under `LC_ALL=C`
and fail on an exit 1 that comes with an `error:` or `fatal:` line, and fail
on a `numstat` count that is neither digits nor `-`.
## Objects, trees and ref plumbing

| TypeScript | Rust |
|---|---|
| `forEachRef(pattern, { format, sort, count, contains })` (a pattern or an array) | `for_each_ref(&[patterns], &ForEachRefOptions::new().format(f).sort(k).count(n).contains(c))` |
| `refs(pattern)` → `RemoteRef { sha, ref }` | `refs(&[patterns])` → `RefRow { sha, refname }` (`ref` is a keyword) |
| `parseRefRows(rows)`, `REF_FORMAT` | `parse_ref_rows(rows)`, `REF_FORMAT` |
| `lsTree(rev, { recursive, long, paths })` → `TreeEntry { mode, type, sha, sizeBytes, path }` | `ls_tree(rev, &LsTreeOptions::new().recursive(true).long(true).paths(p))` → `TreeEntry { mode, object_type, sha, size_bytes, path }` |
| `catFileBatch(names, { maxBytes, chunkBytes })` → a `Map` in name order | `cat_file_batch(&names, &CatFileBatchOptions::new().max_bytes(n).chunk_bytes(n))` → `Vec<(String, CatFileEntry)>` in name order |
| `catFileBatchChunks(names, opts)`, a generator of maps | `cat_file_batch_chunks(&names, &opts)?`, a `CatFileChunks` iterator of `Result<Vec<(String, CatFileEntry)>, GitFailure>` |
| `{ kind: 'text' \| 'binary' \| 'too-large' \| 'not-blob' \| 'missing' }` | `CatFileEntry::Text \| Binary \| TooLarge \| NotBlob { object_type, .. } \| Missing` |
| `fileBytesAt(rev, path)` → `Buffer \| null` | `file_bytes_at(rev, path)` → `Option<Vec<u8>>` |
| `objectFormat()`, `emptyTreeId(format)`, `EMPTY_TREE_SHA1`, `EMPTY_TREE_SHA256` | `object_format()` → `ObjectFormat`, `format.empty_tree_id()`, `EMPTY_TREE_SHA1`, `EMPTY_TREE_SHA256` |
| `hashObject(content, { write, type })` | `hash_object(bytes, &HashObjectOptions::new().write(true).object_type(ObjectType::Tree))` |
| `hashObjectFile(path, { write, type, noFilters })` | `hash_object_file(path, &HashObjectFileOptions::new().write(true).no_filters(true))` |
| `mktree([{ mode, type, sha, path }])` | `mktree(&[MktreeEntry::new(mode, sha, path).object_type(t)])`; `MktreeEntry::from(&tree_entry)` turns an `ls_tree` row into one |
| `commitTree(tree, { parents, message })` | `commit_tree(tree, &parents, message)` |
| `readTree(rev, { env: { GIT_INDEX_FILE } })`, `writeTree(…)` | `git.with_call(&CallOptions::new().env("GIT_INDEX_FILE", p)).read_tree(rev)`, `.write_tree()` |
| `updateRef(ref, sha, { oldSha, reason })`, `oldSha: null` | `update_ref(name, sha, old_sha, reason)` with `Option<&str>`s, `None` for "must not exist" |
| `deleteRef(ref, { expected })` | `delete_ref(name, expected)` |
| `mergeTree(ours, theirs, { mergeBase })` → `{ status: 'clean', tree }` | `merge_tree(ours, theirs, Some(base))` → `MergeTreeOutcome::Clean { tree }` or `Conflict { tree, conflicts }` |

The argv, absence codes and checks are the twin's. Where they differ:

- A refusal names the Rust method and parameter: `typed-git: update_ref:
  old_sha must be a full sha, or None for "must not exist" (got "HEAD")`. A
  `type` outside the four object types, a negative `maxBytes` and a missing
  `oldSha` cannot be written in Rust, so those refusals do not exist.
  `chunk_bytes(0)` is refused, as the twin refuses `chunkBytes: 0`.
- `hash_object` takes any bytes, where the twin's `content` is a string, so
  content that is not UTF-8 hashes as it is.
- An answer `cat_file_batch` cannot read is an `exit` failure naming the
  command; the twin throws a plain `Error` there. An `ls_tree` row with a type
  git never prints is the same failure, where the twin passes the text on.
- Each `--batch` run gets an output cap sized to its blobs unless the client
  (`with_max_output_bytes`) or the call (`with_call`) sets one; in the twin,
  a call's `maxOutputBytes` wins the same way.
- `CatFileChunks` runs git as it is advanced, like the twin's generator. The
  argument checks run when `cat_file_batch_chunks` is called, not at the
  first item.

`Git::file_bytes_at(rev, path)` reads `cat-file blob`, so no textconv
applies, and takes the path from the repository root (`./path` for one
relative to the cwd).

## Async and backends

There is no async client and no backend interface. The twin's `AsyncGit`
runs verbs through a `GitBackend`, which describes each operation as data so
a non-CLI git could answer it. The Rust crate runs git through command-seam's
synchronous `CommandRunner`, the same seam the twin's sync `Git` uses, so a
test or a host replaces the runner, not a backend. From async code, run the
client on a blocking thread (`tokio::task::spawn_blocking`); a client is
`Send + Sync` and cheap to clone.

## Finding git

`gitInstall({ env, timeoutMs })` is `git_install(&GitInstallOptions::new()
.env("PATH", p).timeout(d))`, a free function in both: where the default
runner finds `git`, and its version, or `None`.

The twin's default runner is `spawnRunner('git', { absolutePathOnly: true })`.
The Rust default is `AbsolutePathRunner::git()`, which does the same: it
searches the absolute entries of the effective `PATH` (the client's `PATH`
when it sets one) and skips `.`, empty and other relative entries. The
version probe is cached per runner and `PATH`, as the twin's is per runner
object and `PATH`.

## URLs, remotes, checkouts and environment helpers

| TypeScript | Rust |
|---|---|
| `parseGitUrl(ref)` → `{ type, … }` | `parse_git_url(ref)` → `GitHostInfo { kind, … }` (`type` is a keyword) |
| `parseRemoteRepo`, `parseRemoteUrl`, `isSshRemote` | `parse_remote_repo`, `parse_remote_url`, `is_ssh_remote` |
| `gitSshUrl(ref)` | `git_ssh_url(ref)` |
| `parseRepoRef(input, 'ssh')` → `{ host, owner, repo, cloneUrl, committish }` | `parse_repo_ref(input, CloneProtocol::Ssh)` → `RepoRef { …, clone_url, … }` |
| `readRemote(url)`, `readRemote(url, resolver)` | `read_remote(url)`, `read_remote_with(url, &resolver)` |
| `sshAliasResolver(runner)` | `ssh_alias_resolver(Arc::new(runner))`, an `SshResolver`; any `Fn(&str) -> Option<String>` is a resolver |
| `sameRepo(a, b)` | `same_repo(&a, &b)` on `RepoCoordinate` |
| `checkoutRoot`, `discoverCheckouts`, `scanForCheckouts` | `checkout_root`, `discover_checkouts`, `scan_for_checkouts` |
| `{ maxDepth, warnAfter: Infinity, onWarn }` | `DiscoverCheckoutsOptions::new().max_depth(n).warn_after(None).on_warn(f)` |
| `gitConfigEnv(entries, process.env)` | `git_config_env(entries)` (reads the process environment) or `git_config_env_over(entries, lookup)` |
| `hooksOffEnv()`, `REPOSITORY_VARS`, `withoutRepositoryVars(runner)` | `hooks_off_env()`, `REPOSITORY_VARS`, `WithoutRepositoryVars::new(runner)` |
| `resolveGitDirs(dir, { fs, invalid: 'null' })` → `GitDirs \| null` | `resolve_git_dirs(dir, &ResolveGitDirsOptions::new().fs(&my_fs).invalid(InvalidGitLink::None))` → `io::Result<Option<GitDirs>>` |
| `GitDirsFs`, `nodeGitDirsFs` | the `GitDirsFs` trait, `StdGitDirsFs` |
| `commonDirSource: 'self' \| 'commondir' \| 'inferred'` | `CommonDirSource::Itself \| Commondir \| Inferred` (`Self` is a keyword) |

`parse_git_url` is a port of the part of `hosted-git-info` the twin uses,
reading URLs with the WHATWG parser of the `url` crate, as `new URL` does. It
keeps that library's quirks, so both twins read every input alike; the
`url_*` sections of the [conformance suite](../../../../conformance/typed-git/README.md)
check it against values the twin produced.

## Status, the index, ignore and attributes

| TypeScript | Rust |
|---|---|
| `git.statusPorcelain({ paths })` | `git.status_porcelain(&paths)` (`&[]` for the whole tree) |
| `git.statusEntries({ ignored })` | `git.status_entries(ignored)`; `StatusEntry { x, y, path }` with `char` columns |
| `git.isDirty({ paths })` | `git.is_dirty(&paths)` |
| `git.hasStagedChanges({ allSubmodules, intentToAdd })` | `git.has_staged_changes(&HasStagedChangesOptions::new().all_submodules(all_submodules).intent_to_add(intent_to_add))` |
| `git.checkIgnore(paths)` → `Set<string>` | `git.check_ignore(&paths)` → `BTreeSet<String>` |
| `git.checkIgnoreVerbose(paths)` | `git.check_ignore_verbose(&paths)` → `Vec<IgnoreMatch>` (`line: u32`) |
| `git.checkAttr(attrs, paths)` | `git.check_attr(&attrs, &paths)` → `Vec<AttrValue>` |
| `git.lsFiles({ withTree, cached, others, excludeStandard, directory, paths })` | `git.ls_files(&LsFilesOptions::new().with_tree("HEAD").cached(true)…)` |
| `git.statusReport({ paths, untrackedFiles, ignored, noRenames, ignoreSubmodules })` | `git.status_report(&StatusReportOptions::new().paths(p).untracked_files(UntrackedFiles::Normal)…)` |
| `parseStatusV2(stdout)` → `StatusReport \| null` | `parse_status_v2(stdout)` → `Option<StatusReport>` |
| `git.repoState()` | `git.repo_state()` |
| `git.gitPath(name)`, `git.gitPaths(names)` | `git.git_path(name)`, `git.git_paths(&names)` |
| `git.rmCached(paths, { recursive, ignoreUnmatch, quiet })` | `git.rm_cached(&paths, &RmCachedOptions::new().recursive(true)…)` |
| `git.restore(paths, { source, staged, worktree })` | `git.restore(&paths, &RestoreOptions::new().source("HEAD").staged(true)…)` |
| `git.checkoutIndex(paths, { all, prefix, force })` | `git.checkout_index(&paths, &CheckoutIndexOptions::new().all(true)…)` |
| `git.configGetRegexp(pattern, { scope })` → `ConfigEntry[]` | `git.config_get_regexp(pattern, scope)` → `Vec<ConfigEntry>` |
| `git.lsFilesTagged()` | `git.ls_files_tagged()` → `Vec<TaggedFile>` (`tag: char`) |
| `git.submodules()` | `git.submodules()` → `Vec<IndexSubmodule>` |
| `git.lsFilesUnmerged()` | `git.ls_files_unmerged()` → `Vec<UnmergedEntry>` (`stage: u8`) |
| `git.add(paths, { all, update, intentToAdd })` | `git.add(&paths, &AddOptions::new().all(true)…)` |
| `git.clean({ directories, nested })` | `git.clean(&CleanOptions::new().directories(true)…)` |
| `git.resetHard(rev)` | `git.reset_hard(rev)` |
| `git.resetMerge(rev)` | `git.reset_merge(rev)` |
| `git.checkoutSide('ours', paths)` | `git.checkout_side(ConflictSide::Ours, &paths)` |
| `git.checkout(ref, { branch, resetBranch, force, noTrack })` | `git.checkout(ref, &CheckoutOptions::new().branch(b).reset_branch(true)…)` |

Repository-relative paths are `String`s with `/` separators, as git prints
them and as the twin returns them, not `PathBuf`s. `check_ignore` has no
`soft()`, as `checkIgnore` has no `git.soft` form: "could not ask" must not
read as "nothing is ignored".

`reset_hard`, `reset_merge` and `checkout` end the revision with `--`, as the
twin does, so a branch named like a directory is the branch.

A status entry is shaped for each language: the twin's
`StatusReportEntry` keeps git's `kind`, `x`, `y` and the score token
(`R100`), and the Rust `PathStatus` reads them into `staged` and `unstaged`
as `Option<StatusChange>`, `unmerged` as `Option<StatusConflict>`, and
`score` as a number. Both refuse output they cannot read: a record with too
few fields, an `XY` code git does not print, or a rename without its score
or source fails the verb, and `parse_status_v2` / `parseStatusV2` answer
`None` / `null`.
## Remotes and transport

| TypeScript | Rust |
|---|---|
| `git.remotes()` | `git.remotes()` |
| `git.remotesWithUrls()` → `RemoteUrls[]` | `git.remotes_with_urls()` → `Vec<RemoteUrls>` (`fetch_urls`, `push_urls`) |
| `git.remoteGetUrl(name, { push: true })`, `remoteGetUrls` | `git.remote_get_url(name, &RemoteGetUrlOptions::new().push(true))`, `remote_get_urls` |
| `git.remoteHead(remote)` | `git.remote_head(remote)` |
| `git.remoteOwnerRepo()`, `git.remoteOwnerRepo('up')` | `git.remote_owner_repo(None)`, `git.remote_owner_repo(Some("up"))` |
| `git.lsRemote(remote, pattern, { heads, tags })` → `RemoteRef[]` | `git.ls_remote(remote, &LsRemoteOptions::new().pattern(p).heads(true))` → `Vec<RefRow>` (`ref` is `refname`) |
| `git.fetch(remote, refspec, { prune, refmap, quiet, noWriteFetchHead, depth, noTags })` | `git.fetch(remote, &FetchOptions::new().refspec(r).prune(false).refmap(""))`; `prune` unset is `None` |
| `git.fetchMany(remotes, { jobs, … })` | `git.fetch_many(&remotes, &FetchManyOptions::new().jobs(4))` |
| `git.init(path, { bare, initialBranch, quiet })` | `git.init(&InitOptions::new().path(p).initial_branch("main"))` |
| `git.clone(url, dest, { depth, branch, bare, mirror, singleBranch, noTags, noCheckout, quiet })` | `git.clone_repo(url, &CloneOptions::new().dest(d).depth(1))`: a method named `clone` would hide `Clone::clone` |
| `git.push(remote, refspec, { forceWithLease, delete, atomic })` → `PushReport` | `git.push(remote, &[refspec], &PushOptions::new().force_with_lease(lease))` → `PushReport` |
| `{ forceWithLease: { ref, expect } }`, `[…]`, `true` | `ForceLease::at(ref, sha)` or `ForceLease::absent(ref)`, a `Vec<ForceLease>`, `ForceWithLease::Unpinned` |
| `forceWithLeaseArg(lease)` | `force_with_lease_arg(&lease)` |
| `ref.flag === '!'`, `ref.rejection === 'stale'` | `r.flag == PushFlag::Rejected`, `r.rejection == Some(PushRejection::Stale)` |
| `ref.rawReason`, `ref.detail` | `r.raw_reason`, `r.detail` (both `None` where the twin has `null` or no field) |
| `PUSH_REJECTIONS[kind]` | `kind.info()`; `PushRejection::ALL` lists the kinds |
| `git.pull({ remote, refspecs, ffOnly, noFf, rebase, autostash, quiet })` | `git.pull(&PullOptions::new().remote(r).refspec(s).ff_only(true))`; `rebase` unset is `None` |
| `git.remoteAdd(name, url)` | `git.remote_add(name, url)` |
| `git.remoteSetHead(remote, { branch } \| { auto: true } \| { delete: true })` | `git.remote_set_head(remote, &RemoteSetHead::Branch(b) \| Auto \| Delete)` |
| `git.remoteSetBranches(remote, branches, { add: true })` | `git.remote_set_branches(remote, &branches, &RemoteSetBranchesOptions::new().add_branches(true))` |

A refspec, remote, branch, pattern, URL or path that starts with `-` is
refused, as the twin refuses it. So are the twin's other `TypeError`s: an
empty refspec, lease, remote or branch list, and a `depth` or `jobs` of 0.
The twin's `remoteSetHead` refuses a mix of `branch`, `auto` and `delete` at
run time; `RemoteSetHead` is an enum, so a mix cannot be written.

A timeout or process group for a fetch, push or clone is the client's, as for
every verb: `git.with_timeout(d)`, `git.with_process_group(&groups)`, or
`git.with_call(&CallOptions::new().timeout(d))`. The twin's `timeoutMs` call
option is that.

| TypeScript | Rust |
|---|---|
| `git.upstreamOfHead()` → `Upstream \| null` | `git.upstream_of_head()` → `Option<Upstream>` |
| `git.pushUpstream(opts)` → `PushReport \| null` | `git.push_upstream(&PushOptions::new())` → `Option<PushReport>` |
| `git.cloneAtRef(url, dest, ref)` | `git.clone_at_ref(url, dest, Some(r))` |
| `git.refreshToRef(ref)` | `git.refresh_to_ref(Some(r))`; `None` is `HEAD` |
| `git.cachedCheckout(url, dest, ref)` → `CachedCheckout` | `git.cached_checkout(url, dest, Some(r))` → `CachedCheckout` |

Both twins run their checkout as `checkout <ref> --`:
without the `--`, a ref that names no commit but matches a file restores
that file and exits 0. Both refuse a ref that starts with `-` before the
first clone, and both fail a checkout with no HEAD commit with the git
failure (`exit`), saying so.

## What one side has and the other does not

The twins are kept at parity even where one side has no caller. What is
left on one side only is idiom, or a convenience whose twin is a one-line
composition:

| Only in TypeScript | Why | In Rust |
|---|---|---|
| `AsyncGit`, `GitBackend`, `cliBackend`, `partialBackend` | Rust code runs blocking calls on a thread | see [Async and backends](#async-and-backends) |
| `rawBytes`, `rawBytesChecked`, `bytesRunner` | the Rust runner keeps bytes | `raw`, `raw_checked` |
| `git.try.x()`, `git.soft.x()` | `Result` is the `try` form | `git.x()`, `git.x().soft()` |
| `compareGitVersions(a, b)` | Rust's `GitVersion` is `Ord` | `a.cmp(&b)`, `a < b` |
| `describeGitFailure`, `withoutRepositoryVars` | methods and types in Rust | `failure.describe()`, `WithoutRepositoryVars::new` |
| `GIT_FEATURES`, `PUSH_REJECTIONS`, `emptyTreeId(format)` | tables and lookups as methods on the enum | `GitFeature::ALL` with `minimum()`, `PushRejection::ALL` with `info()`, `format.empty_tree_id()` |
| `asAsync(git)` | no async client | — |
| re-exports of command-seam (`CommandFailed`, `spawnRunner`, `runChecked`, …) | Rust callers depend on the `command-seam` crate itself | `command_seam::…` |

| Only in Rust | Why | In TypeScript |
|---|---|---|
| `with_config`, `CallOptions::config`, `with_env_removed`, process groups, kill grace | the client's own settings | a call's `env` (`gitConfigEnv`) |
| `WorktreeAddOptions::hooks_path` | one `-c core.hooksPath` for the add alone | `worktreeCreate`'s `hooksPath`, or `gitConfigEnv` |
| `DiffEntry::kind()`, `score()` | reads the status token into an enum and a number | `entry.status` |
| `clone_repo` | a method named `clone` would hide `Clone::clone` | `clone` |

Not on the Rust client, because the twin has no such method and each is a
composition of verbs both have. The 0.4 free functions of these names went
this way in 0.25 (the [CHANGELOG](../../CHANGELOG.md) maps every removed
item):

- `commit_all(message)`: `add(&[], &AddOptions::new().all(true))`, `commit`,
  then `resolve_ref("HEAD")`.
- `add_intent(paths)`: `add` with `intent_to_add(true)` on
  `with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))`.
- `is_clean()`: `!is_dirty(&[])?`.
- `status_report_of(paths)`: `StatusReportOptions::paths`.
- `DiffNameStatusOptions::between(a, b)`: `range("a..b")`.
- where git is installed: the free function `git_install`, as the twin has.
  `Git::git_path(name)` is `rev-parse --git-path`, the twin's `gitPath`.

Ported to TypeScript in 0.25 rather than left out, because they are behaviour
and not a one-line composition: `commitOnly` (literal pathspecs, and the sha
read back), and `revertOnly` (which commits the whole index and rolls back
with `reset --merge`).

## Testing

`@osdlc/typed-git/testing` is the `testing` cargo feature:

| TypeScript | Rust |
|---|---|
| `makeGitFixture({ … })` | `make_git_fixture(&MakeGitFixtureOptions::new()…)?` |
| `makeOriginAndCheckout`, `makeBareAndWorker` | `make_origin_and_checkout`, `make_bare_and_worker` |
| `fixture.commit(msg, files, { date, env })` | `fixture.commit(msg, &[(path, text)])?`, `fixture.commit_with(msg, files, &FixtureCommit::new().date(…))?` |
| `fixture.cleanup()` | dropping the fixture (or `fixture.cleanup()`) |
| `IDENTITY` | `IDENTITY` |
