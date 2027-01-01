# typed-git

Typed Rust calls over the `git` command line: the Rust twin of
[`@osdlc/typed-git`](../../ts/typed-git/README.md).

A program that drives git by hand ends up with the same code in many places:
build an argument list, spawn `git`, check the exit code, trim stdout, and
parse text such as `git status` output. Each copy gets a detail wrong, such
as a ref read as an option, an exit code read as a failure when it is an
answer, or a push that waits for a password. This crate does that work once.

- **`Git`**, a client bound to a directory, runs every verb through a
  [command-seam](../command-seam/README.md) `CommandRunner`, so a test swaps
  in a fake and a host sets its environment, `-c` settings, timeout and
  output cap once. Each method returns a typed value or a `GitFailure`, and
  an absence git reports by exit code (no such ref, no such key, not a
  repository) is `Ok(None)`, `Ok(vec![])` or `Ok(false)`.
- **URL readers**: `parse_git_url`, `parse_remote_repo`, `parse_remote_url`,
  `is_ssh_remote`, and `read_remote`, which resolves an SSH config alias
  through `ssh -G`.
- **Checkouts without git**: `checkout_root` and `discover_checkouts` read
  the filesystem only.
- **Environment helpers**: `git_config_env`, `hooks_off_env` and
  `WithoutRepositoryVars`.
- **`testing`** (a cargo feature): throwaway repositories for tests.

It is for tools that already depend on the `git` binary and want a small,
typed layer over it.

## Install

```sh
cargo add typed-git
```

The crate is imported as `typed_git`. It needs git 2.34 or later at run time, found on an absolute
`PATH` entry (see [Finding git](#finding-git)).

## Quick start

```rust
use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};
use typed_git::{CallOptions, Git, GitFailureKind, SoftResult};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new())?;
    let sha = repo.commit("first", &[("a.md", "a\n")])?;

    // A client bound to a directory. Every call runs `git` there.
    let git = Git::new(repo.dir()).with_config("core.quotePath", "false");
    assert_eq!(git.resolve_ref("HEAD")?, Some(sha));
    assert_eq!(git.current_branch()?.as_deref(), Some("main"));

    // An absence is an answer, not an error.
    assert_eq!(git.resolve_ref("no-such-branch")?, None);
    assert_eq!(git.config_get("no.such-key", None)?, None);

    // Outside a repository, a question that needs one fails, typed.
    let elsewhere = tempfile::tempdir()?;
    let outside = git.at(elsewhere.path());
    assert_eq!(outside.top_level()?, None);
    let failure = outside.current_branch().unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::NotARepo);
    // ...unless you ask for the soft reading, which folds it to the absence.
    assert_eq!(outside.current_branch().soft()?, None);

    // Per-call options lay over the client's.
    let quick = git.with_call(&CallOptions::new().timeout(std::time::Duration::from_secs(5)));
    assert!(quick.has_history()?);
    Ok(())
}
```

`examples/status.rs` prints a repository's status through the client:
`cargo run --example status -- <path>`.

## The client

`Git::new(cwd)` binds a client to a directory. Its settings apply to every
call it makes, and the `with_*` methods return a changed client:

| Method | What it sets |
|---|---|
| `with_runner(runner)` | the `Arc<dyn CommandRunner>` that runs git (default: `AbsolutePathRunner::git()`) |
| `with_git_dir(path)`, `with_work_tree(path)` | `--git-dir=` and `--work-tree=` before every verb |
| `with_config(key, value)` | a `-c key=value` before every verb |
| `with_env(name, value)`, `with_env_removed(name)`, `with_envs(pairs)` | the child's environment, over the inherited one |
| `with_timeout`, `with_max_output_bytes`, `with_process_group`, `with_kill_grace` | the command-seam run limits |
| `with_git_version(version)` | a pinned git version: no `git --version` probe |

`git.at(dir)` is the same client in another directory, and
`git.with_call(&CallOptions)` is the same client with per-call options laid
over its own (environment and `-c` settings added, limits replaced). Clients
are cheap to clone and share the runner and its version cache.

`raw(args)` runs any git command and returns its `CommandResult` with the
output as bytes. `raw_checked(args)` does the same and fails on anything but
exit 0.

### Verbs

| Method | git | Absence |
|---|---|---|
| `version()` | `--version` (probed once per runner, under `LC_ALL=C`) | — |
| `rev_parse(args)` | `rev-parse <args>` | `None` on exit 1 |
| `resolve_ref(name)` | `rev-parse --verify --quiet <name>` | `None` on exit 1 |
| `has_history()` | `resolve_ref("HEAD")` | `false` before the first commit |
| `head_ref()` | `rev-parse --abbrev-ref HEAD` | — (`"HEAD"` when detached) |
| `symbolic_ref(name)` | `symbolic-ref <name>` | `None` on exit 128 (not symbolic) |
| `current_branch()` | `branch --show-current` | `None` when detached |
| `branches(pattern)` | `branch --list --no-column --format=%(refname) [pattern]`, the `refs/heads/` rows | `[]` |
| `branch_exists(name)` | `branches(Some(name))` | `false` |
| `object_exists(rev)` | `cat-file -e <rev>` | `false` on exit 1 or 128 |
| `top_level()` | `rev-parse --show-toplevel` | `None` outside a repository |
| `git_common_dir()` | `rev-parse --path-format=absolute --git-common-dir` | `None` outside a repository |
| `git_dir()` | `rev-parse --absolute-git-dir` | `None` outside a repository |
| `main_checkout()` | the checkout that owns the store, from the queries above | `None` outside one, or for a bare store |
| `config_get(key, scope)` | `config [--local\|--global\|--system] --get <key>` | `None` on exit 1 |
| `config_get_all(key, scope)` | `config [scope] --get-all -z <key>` | `[]` on exit 1 |
| `config_get_bool(key, scope)` | `config [scope] --type=bool --get <key>` | `None` on exit 1 |
| `worktrees()` | `worktree list --porcelain -z` (newline form before git 2.36) | — |
| `status_porcelain(paths)` | `status --porcelain --untracked-files=normal [-- <paths>]` | `[]` on a clean tree |
| `status_entries(ignored)` | `status --porcelain -z --untracked-files=all [--ignored]` | `[]` on a clean tree |
| `status_report(&StatusReportOptions)` | `status --porcelain=v2 --branch -z --untracked-files=<all\|normal\|no> --renames\|--no-renames --ahead-behind [--ignored] [--ignore-submodules=] [-- <paths>]` | — (no `entries` on a clean tree) |
| `is_dirty(paths)` | `status_porcelain(paths)` | `false` on a clean tree |
| `has_staged_changes(opts)` | `diff --no-relative --cached --quiet [--ignore-submodules=none] [--ita-visible-in-index]` | `false` on exit 0 (exit 1 is `true`) |
| `repo_state()` | `git_paths` of the seven markers, then `symbolic_ref("HEAD")` | — |
| `git_path(name)`, `git_paths(names)` | `rev-parse --path-format=absolute --git-path <name>…` | — (a count that does not match fails) |
| `check_ignore(paths)` | `check-ignore --stdin -z` | empty set on exit 1; no git for no paths |
| `check_ignore_verbose(paths)` | `check-ignore -v --stdin -z` | `[]` on exit 1; no git for no paths |
| `check_attr(attrs, paths)` | `check-attr --stdin -z <attrs>` | `[]` without git for no attrs or no paths |
| `ls_files(opts)` | `ls-files -z [--with-tree=<t>] [--cached] [--others] [--exclude-standard] [--directory] [-- <paths>]` | `[]` |
| `ls_files_tagged()` | `ls-files -v -z` | `[]` |
| `submodules()` | `ls-files --stage -z`, the mode `160000` rows | `[]` |
| `ls_files_unmerged()` | `ls-files -u -z` | `[]` |
| `add(paths, opts)` | `add [--all] [--update] [--intent-to-add] -- <paths>` | — |
| `rm_cached(paths, &RmCachedOptions)` | `rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>` | — |
| `restore(paths, &RestoreOptions)` | `restore [--source=<t>] [--staged] [--worktree] -- <paths>` | — |
| `checkout_index(paths, &CheckoutIndexOptions)` | `checkout-index [-f] [--prefix=<p>] (-a \| -- <paths>)` | — |
| `clean(opts)` | `clean -f`, `-fd`, `-ff` or `-ffd` | — |
| `reset_hard(rev)` | `reset --hard <rev> --` | — |
| `reset_merge(rev)` | `reset --merge <rev> --` — as `merge --abort` resets: unmerged entries go back too, and unstaged changes to files the reset need not touch stay | — |
| `checkout_side(side, paths)` | `checkout --ours\|--theirs -- <paths>` | — (no git for no paths) |
| `checkout(ref, opts)` | `checkout [--force] [-b\|-B <branch> [--no-track]] <ref> --` | — |
| `show_at_rev(rev, path)` | `show <rev>:<path> --` | `None` on exit 128 |
| `show_at_rev_checked(rev, path)` | `show <rev>:<path> --` | — (a missing path fails) |
| `merge_base(a, b)` | `merge-base <a> <b>` (under `LC_ALL=C`) | `None` on exit 1 (unrelated histories); exit 1 with an `error:` or `fatal:` line fails |
| `merge_base_independent(revs)` | `merge-base --independent <revs>` | — |
| `merge_base_octopus(revs)` | `merge-base --octopus <revs>` | `None` on exit 1 |
| `is_ancestor(a, b)` | `merge-base --is-ancestor <a> <b>` | `false` on exit 1 |
| `ahead_behind(base, tip)` | `rev-list --left-right --count <base>...<tip> --` | — |
| `cherry(upstream, head)` | `cherry <upstream> [head]` | `[]` |
| `log(&opts)` | `log --no-show-signature [flags] [--patch <pinned patch flags> --unified=<n>] [rev] [range] [--not …] [-- paths]`, raw stdout | — (an empty repository fails) |
| `log_lines(&opts)` | `log(&opts)`, split into non-blank lines | — |
| `log_oneline(&opts)` | `log --no-show-signature --format=tformat:%h %s …` | — |
| `rev_list_count(&RevSelection)` | `rev-list --count [<rev>] [<range>] [--branches…] [--not …] -- [paths]`; refused without a rev, a range or a `ref_sets` selector; a count that is not digits is an `Exit` failure | — |
| `reflog(ref, &ReflogOptions)` | `log --no-show-signature -g -z --format=… [--max-count=<n>] <ref> --` | — |
| `log_subject(rev)` | `log --no-show-signature -1 --format=%s <rev> --` | `None` on exit 128 |
| `diff_text(rev, &opts)` | `diff <pinned patch flags> --unified=<n> [--cached] [--binary] [-M] [rev] [--] [paths]`, `GIT_DIFF_OPTS` removed | `""` when nothing differs |
| `diff_no_index(a, b, &DiffNoIndexOptions)` | `diff <pinned patch flags> (--unified=<n> \| --stat \| --numstat) [--binary] [-M] --no-index -- <a> <b>` (`LC_ALL=C`, no `GIT_DIFF_OPTS`); needs no repository; refused: `-` as a path, `stat` with `numstat`, either with `context` or `binary` | `""` when the same; exit 1 with output is the diff |
| `diff_added_file(path, context)` | `diff <pinned patch flags> --no-index -- /dev/null <path>` | — (exit 1 with output is the answer) |
| `diff_name_only(&opts)` | `diff --name-only -z [--cached] [--diff-filter=] --find-renames[=<n>%]\|--no-renames [range…] [--] [paths]` | `[]` |
| `diff_name_status(&opts)` | `diff --no-color --no-relative --name-status -z [--cached] --find-renames[=<n>%]\|--no-renames [--ignore-submodules=] [range] [--] [paths]` | `[]` |
| `diff_stat(&opts)` | `diff --stat [range…] [--] [paths]`, raw stdout | `""` |
| `diff_check(&opts)` | `diff --check [-- paths]` | findings on exit 1 or 2 are `ok: false` |
| `diff_tree(rev, &opts)` | `diff-tree -r --no-commit-id [--root] [--no-renames] [-M] --name-status -z <rev> -- [paths]` | `[]` |
| `diff_tree_numstat(rev, &opts)` | `diff-tree -r --no-commit-id [--root] [--no-renames] --numstat -z <rev> -- [paths]` | `[]`; `None` counts for a binary file |
| `commit_paths(rev)` | `diff-tree -r -z --no-commit-id --root --no-renames --ignore-submodules=none --name-only <rev> --` | `[]` |
| `short_sha(rev, length)` | `rev-parse --verify --quiet --short[=<n>] <rev>` | `None` on exit 1 |
| `grep(pattern, &opts)` | `grep [-n] [-E] [--no-color] -e <pattern> [rev] [-- paths]` | `[]` on exit 1 |
| `worktree_add(path, &WorktreeAddOptions)` | `[-c core.hooksPath=<hooks>] worktree add [--detach] [-b\|-B <branch>] <path> [<start>]` | — |
| `worktree_remove(path, force)` | `worktree remove [--force] <path>` | — |
| `worktree_move(from, to, force)` | `worktree move [--force] <from> <to>` | — |
| `worktree_lock(path, reason)` | `worktree lock [--reason=<r>] <path>` | — |
| `worktree_unlock(path)` | `worktree unlock <path>` | — |
| `worktree_prune(&WorktreePruneOptions)` | `worktree prune --verbose [--dry-run] [--expire=<t>]` (`LC_ALL=C`), its stdout (git 2.34) and stderr (2.35 and later) read into `PrunedWorktree`s; other lines are skipped, or with `strict(true)` any non-blank line on either stream that is not a `Removing worktrees/` line is an `Exit` failure whose `unreadable()` is the first such line | `[]` |
| `worktree_create(base, branch, id, hooks_path)` | `worktree_add` at `<base>/<id>`, making `base` and `branch` unless they exist | — (an existing path is answered as it is) |
| `worktree_is_healthy(path)` | `top_level` and `has_history` in `path` | `false` for a missing, broken or nested path |
| `worktree_discard(path)` | `worktree remove --force <path>` | — (nothing done when `path` is missing) |
| `commit(&CommitMessage, &CommitOptions)` | `commit [flags] (-m <s> [-m <b>] \| -F <file> \| -F -) [-- <paths>]` | — |
| `commit_only(paths, message, author)` | `commit [--author=<a>] -m <message> -- <paths>` with `GIT_LITERAL_PATHSPECS=1`, then HEAD's sha | — |
| `revert(rev, &RevertOptions)` | `revert --no-edit [--no-commit] [-m <n>] <rev>` | — |
| `revert_abort()`, `revert_quit()` | `revert --abort`, `revert --quit` | — |
| `revert_only(rev, message, author)` | `commit_paths(rev)`, `rev-parse --git-path` for an operation under way, `diff --no-relative --cached --quiet --ignore-submodules=none --ita-visible-in-index`, `revert --no-edit --no-commit <rev>`, then `commit --allow-empty` of the whole index | `None` when `rev` changes no file or its revert changes nothing (after `revert --quit`); anything staged (an intent-to-add entry or a submodule commit included), or a merge, cherry-pick, revert, rebase or `git am` under way or a multi-commit sequence stopped, is refused up front; a revert git refuses is left alone; a conflict or failed commit rolls back with `reset --merge HEAD` and `revert --quit`, and when that reset fails, `revert --quit` is not run and the reset's own failure is returned, with its real exit code (128) and a message that names the step that failed and the reset: restore the files it names (`git restore <path>`), then run `git revert --abort`; `git stash` would clear the revert |
| `config_set(key, value, scope)` | `config [scope] <key> <value>` | — |
| `config_add(key, value, scope)` | `config [scope] --add <key> <value>` | — |
| `config_unset_all(key, scope)` | `config [scope] --unset-all <key>` | `false` on exit 5 |
| `config_get_regexp(pattern, scope)` | `config [scope] --get-regexp -z <pattern>` | `[]` on exit 1 |
| `config_remove_section(name)` | `config --remove-section <name>` | `false` on exit 128 |
| `delete_branch(name, force)` | `branch -d\|-D <name>` | — |
| `merge(ref, &MergeOptions)` | `merge --no-edit [--no-ff] [--no-commit] [--ff-only] [-m <msg>] <ref>` (`LC_ALL=C`) | `Conflict` on exit 1 with a conflict report on stdout |
| `merge_abort()` | `merge --abort` | — |
| `rebase(onto, &RebaseOptions)` | `rebase [--autostash] [--fork-point] <onto>` or `rebase [--autostash] --onto <onto> <upstream>` (`LC_ALL=C`) | `Conflict` on exit 1 with a conflict report on stdout |
| `rebase_abort()` | `rebase --abort` | — |
| `rebase_continue()` | `-c core.editor=true rebase --continue` (`LC_ALL=C`) | `Conflict` on exit 1 with a conflict report on stdout |
| `gc(&GcOptions)` | `gc [--auto] [--aggressive] [--prune=<date> \| --no-prune] [--quiet]` | — |
| `maintenance_run(&MaintenanceRunOptions)` | `maintenance run [--auto] [--quiet] [--task=<t>]…` | — |
| `submodule_update()` | `-c protocol.file.allow=never -c protocol.ext.allow=never submodule update --init --recursive --checkout` | — |
| `submodule_sync(&SubmoduleSyncOptions)` | `submodule sync [--recursive] [--quiet] [-- <paths>]` | — |
| `for_each_ref(patterns, &ForEachRefOptions)` | `for-each-ref --format=<fmt> [--sort=] [--count=] [--contains=] <patterns>` | `[]` when nothing matches |
| `refs(patterns)` | `for_each_ref` in `REF_FORMAT`, split by `parse_ref_rows` into `RefRow { sha, refname }` | `[]` |
| `ls_tree(rev, &LsTreeOptions)` | `ls-tree -z [-r] [--long] <rev> [-- <paths>]` | `[]` when the paths match nothing |
| `cat_file_batch(names, &CatFileBatchOptions)` | `cat-file --batch-check`, then `cat-file --batch` for the blobs within `max_bytes` | `CatFileEntry::Missing` per name |
| `cat_file_batch_chunks(names, &CatFileBatchOptions)` | the same, one `--batch` per group of about `chunk_bytes`, as an iterator | as above |
| `file_bytes_at(rev, path)` | `cat-file blob <rev>:<path>` (bytes, no textconv) | `None` on exit 128 |
| `object_format()` | `rev-parse --show-object-format` | — |
| `hash_object(content, &HashObjectOptions)` | `hash-object [-t <type>] [-w] --stdin` | — |
| `hash_object_file(path, &HashObjectFileOptions)` | `hash-object [-t <type>] [-w] [--no-filters] -- <path>` | — |
| `mktree(entries)` | `mktree -z` (entries checked first, see below) | — |
| `commit_tree(tree, parents, message)` | `commit-tree <tree> [-p <parent>]… -m <message>` | — |
| `read_tree(rev)` | `read-tree <rev>` | — |
| `write_tree()` | `write-tree` | — |
| `update_ref(name, sha, old_sha, reason)` | `update-ref [-m <reason>] <ref> <sha> <old_sha or "">` | — |
| `delete_ref(name, expected)` | `update-ref -d <ref> <expected>` | — |
| `merge_tree(ours, theirs, merge_base)` | `merge-tree --write-tree --name-only -z [--merge-base=<base>] <ours> <theirs>` (git 2.38; 2.40 with a base) | — (a conflict is `MergeTreeOutcome::Conflict`) |
| `remotes()` | `remote` | `[]` with no remotes |
| `remotes_with_urls()` | `remote -v`, read into each remote's fetch and push URLs, in git's order | `[]` with no remotes |
| `remote_get_url(name, &opts)` | `remote get-url [--push] <name>` | `None` on exit 2 (no such remote) |
| `remote_get_urls(name, &opts)` | `remote get-url --all [--push] <name>` | `[]` on exit 2 |
| `remote_head(remote)` | `ls-remote --symref <remote> HEAD` | `None` when the remote names no HEAD branch |
| `remote_owner_repo(remote)` | `remote_get_url`, read by `parse_remote_url` (`origin` by default) | `None` for no such remote, or a URL that names no project |
| `ls_remote(remote, &opts)` | `ls-remote [--heads] [--tags] <remote> [pattern]` | `[]` |
| `fetch(remote, &opts)` | `fetch [--quiet] [--prune\|--no-prune] [--refmap=…] [--no-write-fetch-head] [--depth=n] [--no-tags] <remote> [refspec…]` | — |
| `fetch_many(remotes, &opts)` | `fetch --multiple [flags] [--jobs=n] <remote>…` | — |
| `init(&opts)` | `init [--quiet] [--bare] [-b branch] [path]` | — |
| `clone_repo(url, &opts)` | `clone [--quiet] [--bare] [--mirror] [--single-branch] [--no-tags] [--no-checkout] [--depth=n] [--branch ref] <url> [dest]` | — |
| `push(remote, refspecs, &opts)` | `push --porcelain [--delete] [--atomic] [--force-with-lease…] <remote> <refspec…>`, under `LC_ALL=C` | a rejected ref is a value (see [Pushing](#pushing-a-rejected-ref-is-a-value)) |
| `pull(&opts)` | `pull --no-edit [--ff-only] [--no-ff] [--rebase\|--no-rebase] [--autostash] [--quiet] [remote [refspec…]]` | — |
| `remote_add(name, url)` | `remote add <name> <url>` | — |
| `remote_set_head(remote, &how)` | `remote set-head <remote> <branch>\|--auto\|--delete` | — |
| `remote_set_branches(remote, branches, &opts)` | `remote set-branches [--add] <remote> <branch…>` | — |
| `upstream_of_head()` | `current_branch`, then `branch.<name>.remote` and `.merge` | `None` when detached or untracked |
| `push_upstream(&opts)` | `push --porcelain … <remote> HEAD:<merge>` with `GIT_TERMINAL_PROMPT=0` | `None` with no upstream |
| `clone_at_ref(url, dest, reference)` | `clone --quiet --depth=1 --branch <ref>`; when git refuses it, a full `clone --quiet` and `checkout <ref> --` | — |
| `refresh_to_ref(reference)` | `fetch --quiet --depth=1 origin <ref>` (a full fetch when git refuses it), `checkout --force FETCH_HEAD --` | — |
| `cached_checkout(url, dest, reference)` | `clone_at_ref` when `dest` has no `.git`, `refresh_to_ref` there after; then `rev-parse --verify --quiet HEAD` | — |

Absolute paths come back as `PathBuf` in the platform's form; paths relative
to the repository root (the diff and history verbs) as `PathBuf` in git's
spelling, bytes kept on unix, so they can be passed back as pathspecs. A ref,
key, pattern, remote, URL or path that starts with `-` is refused before git
runs, so git never reads it as an option.

Where git reads revisions and pathspecs from the same arguments (`diff`,
`diff-tree`, `log`, `rev-list`, `show`), the verbs end the revisions with
`--`, also with no paths, so a branch named like a directory is read as the
branch rather than failing as "both revision and filename".

A verb with options takes a `<Method>Options` struct:

```rust
use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};
use typed_git::{DiffNameStatusOptions, DiffTextOptions, LogOptions, RefSets, RevSelection};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new())?;
    repo.commit("first", &[("a.md", "one\n")])?;
    std::fs::write(repo.dir().join("a.md"), "two\n")?;
    let git = repo.git();

    let changed = git.diff_name_status(&DiffNameStatusOptions::new())?;
    assert_eq!(changed[0].status, "M");
    let patch = git.diff_text(Some("HEAD"), &DiffTextOptions::new().context(1))?;
    assert!(patch.contains("+two"));
    // Commits no remote-tracking ref has.
    let unpushed = git.log_lines(
        &LogOptions::new()
            .rev("HEAD")
            .not_ref_sets(RefSets::new().all_remotes())
            .format("%s"),
    )?;
    assert_eq!(unpushed, ["first"]);
    // The same, from HEAD and every local branch, counted:
    // `rev-list --count HEAD --branches --not --remotes --`.
    let count = git.rev_list_count(
        &RevSelection::new()
            .rev("HEAD")
            .ref_sets(RefSets::new().all_branches())
            .not_ref_sets(RefSets::new().all_remotes()),
    )?;
    assert_eq!(count, 1);
    Ok(())
}
```

The diff name verbs pin rename detection (`--find-renames` unless
`no_renames` or `rename_threshold` says otherwise), so `diff.renames` cannot
change the answer. `log` with `patch(true)` adds the pinned patch flags and
`--unified=<context>`; `log_oneline` reads `<short sha> <subject>` lines.
`DiffEntry::kind()` and `score()` read a status token, a Rust-only
convenience. `merge_base` fails, rather than answering `None`, on an exit 1
that comes with an `error:` or `fatal:` line.

The plumbing verbs write objects and refs without the index or a checkout:

```rust
use typed_git::{Git, HashObjectOptions, MktreeEntry};

fn store(git: &Git, old: Option<&str>) -> Result<String, typed_git::GitFailure> {
    let blob = git.hash_object(b"data\n", &HashObjectOptions::new().write(true))?;
    let tree = git.mktree(&[MktreeEntry::new("100644", blob, "data.txt")])?;
    let parents: Vec<&str> = old.into_iter().collect();
    let commit = git.commit_tree(&tree, &parents, "store: write")?;
    // Moves the ref only while it is still at `old` (`None`: absent).
    git.update_ref("refs/heads/data", &commit, old, Some("store: write"))?;
    Ok(commit)
}
```

`update_ref` takes `HEAD` or a full `refs/` name only, and an `old_sha` that
is a full sha: there is no unconditional form. `mktree` refuses, before git
runs, an entry that `git fsck --strict` would report: an unknown mode, a type
that does not match the mode, a short sha, a duplicate, empty, `.`, `..`,
`/`- or NUL-bearing name, a name git reads as `.git` in any of its NTFS and
HFS+ spellings, and a `.gitmodules` that is not a file. `cat_file_batch`
reads many objects in a few processes and returns each name's bytes
unchanged; each `--batch` run gets an output cap sized to its blobs unless
the client or the call sets one.

The transport verbs (`fetch`, `fetch_many`, `ls_remote`, `remote_head`,
`push`, `clone_repo` and the cache checkout, `pull`) run under the client's timeout
and process group, so a fetch that hangs is stopped with the `ssh` or
`upload-pack` it started:

```rust,no_run
use std::time::Duration;
use command_seam::ProcessGroups;
use typed_git::{CallOptions, FetchOptions, Git};

# fn main() -> Result<(), typed_git::GitFailure> {
let groups = ProcessGroups::new();
let git = Git::new(".").with_process_group(&groups);
git.with_call(&CallOptions::new().timeout(Duration::from_secs(30)))
    .fetch("origin", &FetchOptions::new().prune(true).quiet(true))?;
# Ok(())
# }
```

`push_upstream` pushes to the tracked branch and never waits for
credentials (`GIT_TERMINAL_PROMPT=0`); a rejected ref is a value in its
report, as from `push`. The cache checkout (`clone_at_ref`, `refresh_to_ref`
and `cached_checkout`) clones another repository at a branch, tag or sha the
first time and fetches into it after, discarding local changes. Each tries
the shallow form first and falls back to the full one only when git ran and
refused it (a failure of kind `Exit`); a timeout or transport failure is not
retried.

To add a verb, follow the recipe in [`src/verbs/mod.rs`](src/verbs/mod.rs).

A verb that takes revisions and accepts `--` always ends them with `--`, so
a branch named like a directory in the tree is read as the branch.
`checkout("a.md", …)` on a name that is only a file fails rather than
restoring the file over its local changes.

### Status

`status_report(&opts)` reads the branch, its upstream, ahead/behind and every
changed path in one `git status`, with each path's staged, unstaged,
untracked and unmerged state side by side:

```rust
use typed_git::{Git, StatusChange, StatusReportOptions};

# fn main() -> Result<(), Box<dyn std::error::Error>> {
# let dir = tempfile::tempdir()?;
let git = Git::new(dir.path());
# git.raw_checked(["init", "--quiet", "--initial-branch=main"])?;
std::fs::write(dir.path().join("a.md"), "one\n")?;
git.add(&["a.md"], &Default::default())?;
std::fs::write(dir.path().join("a.md"), "two\n")?;

let report = git.status_report(&StatusReportOptions::new())?;
assert_eq!(report.branch.as_deref(), Some("main"));
let a = &report.entries[0];
assert_eq!((a.staged, a.unstaged), (Some(StatusChange::Added), Some(StatusChange::Modified)));
# Ok(())
# }
```

`StatusReportOptions` limits it to pathspecs (`paths`), and sets
`--untracked-files` (`all` by default, each file listed), `--ignored`,
`--no-renames` and `--ignore-submodules`. `parse_status_v2` reads output
you already have. To read each path
literally, set `GIT_LITERAL_PATHSPECS=1` on the call with
`git.with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))`
rather than writing `:(literal)<path>`, which git reads as a file name when
the variable is inherited. `repo_state()` says whether a merge, rebase,
cherry-pick or revert is stopped and whether HEAD is detached.

### Writes, merges and rebases

A mutation answers `()` or fails. `merge`, `rebase` and `rebase_continue`
answer an outcome instead: a conflict is a value, `Conflict` with the paths
git's report names and those rerere replayed, and git refusing to start
(an unknown ref, local changes it would overwrite) or a hook refusing the
commit is a failure. They run
under `LC_ALL=C` and `GIT_MERGE_VERBOSITY=2`, so the outcome does not depend on
the caller's locale or `merge.verbosity`.

```rust
use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};
use typed_git::{CommitMessage, CommitOptions, MergeOptions, MergeOutcome};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new())?;
    repo.commit("base", &[("f.txt", "base\n")])?;
    let git = repo.git();
    git.raw_checked(["checkout", "--quiet", "-b", "topic"])?;
    std::fs::write(repo.dir().join("f.txt"), "topic\n")?;
    git.commit_only(["f.txt"], "topic edit", None)?;
    git.raw_checked(["checkout", "--quiet", "main"])?;
    std::fs::write(repo.dir().join("f.txt"), "main\n")?;
    git.raw_checked(["add", "--", "f.txt"])?;
    git.commit(&CommitMessage::subject("main edit"), &CommitOptions::new())?;

    let MergeOutcome::Conflict(conflict) = git.merge("topic", &MergeOptions::new())? else {
        panic!("expected a conflict");
    };
    assert_eq!(conflict.conflicts, ["f.txt"]);
    git.merge_abort()?;
    Ok(())
}
```

`commit_only` commits the paths given, read literally, and answers the new
commit's sha; `revert_only` reverts a commit and commits the whole index, and
answers `None` for a commit that changed no file or whose revert changes
nothing. It refuses, changing nothing, when anything at all is staged or an
operation such as a merge is under way; it leaves a revert git refuses alone,
and rolls back with `reset --merge HEAD` after a conflict or a failed commit,
keeping unstaged changes to other files. When that reset fails, it returns the
reset's failure, naming both steps, and leaves the revert: restore the files
it names (`git restore <path>`), then run `git revert --abort`.
`worktree_create`, `worktree_is_healthy` and `worktree_discard` manage a
worktree under a base directory read from the client's directory.
`WorktreeAddOptions::hooks_path` sets the hooks folder for the add alone, so a
detached add can run no hook.

To stage everything and commit, compose it: `add(&[], &AddOptions::new()
.all(true))`, `commit(…)`, then `resolve_ref("HEAD")`. To add with intent
and literal pathspecs, call `add` with `intent_to_add(true)` on
`git.with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))`.

### Failures

Every method returns `Result<T, GitFailure>`. `failure.kind()` is a
`GitFailureKind`: command-seam's kinds (`not-installed`, `spawn`, `exit`,
`signal`, `timeout`, `output-cap`, `output-incomplete`, …) and git's own
reading of the message (`not-a-repo`, `no-remote`, `remote-unreachable`,
`not-authenticated`, `not-found`, `tls`), plus `unsupported-git` for a git
older than a verb needs and `refused` for an argument refused before git ran.
`kind().as_str()` spells each as the TypeScript twin does.

The failure also carries the argv, the exit code or signal, a one-line
message, a hint where there is one, git's own words (stderr, then stdout) as
`detail`, and the `CommandResult`. When a parse failed on one line of git's
output, as `worktree_prune` with `strict(true)` does, `unreadable()` is that
line, so the caller can report it without reading the output again.
`classify_git_failure` classifies a command-seam `CommandFailed` from your
own git call the same way.

An exit code a verb lists as an absence is an answer only when git exited:
a run that timed out, was killed, or whose output was cut short is a failure
whatever its code.

### Soft readings

`SoftResult::soft()` folds a git failure into the absence value (`None`,
`[]`, `false`) and keeps a `refused` failure, which is a bug in the caller,
as an error. Use `unwrap_or_default()` to fold that too.

### Git versions

Git 2.34 (`GIT_FLOOR`) is the oldest supported. A verb that needs a newer
git names a `GitFeature`; the client probes `git --version` once per runner
and `PATH`, then runs the verb, runs its older form where one gives the same
answer, or fails with `unsupported-git`, naming the feature and the version
it needs. `git_supports(feature, version)` answers the question up front.

### Finding git

The default runner, `AbsolutePathRunner`, looks for `git` on the absolute
entries of `PATH` only, as the twin does: a relative entry such as `.` or
an empty one is skipped, so a checkout cannot plant its own `git`. A `PATH`
the client sets is the one searched.

`git_install(&GitInstallOptions)` answers where that search finds `git` and
which version it is, or `None` when there is none, as the twin's
`gitInstall()` does. `GitInstallOptions::env` sets the `PATH` searched.

## Pushing: a rejected ref is a value

`push` runs `git push --porcelain` and returns one result per ref, so a
lease that lost a race is an answer you can branch on, not stderr you grep:

```rust,no_run
use typed_git::{ForceLease, Git, PushFlag, PushOptions, PushRejection};

# fn main() -> Result<(), Box<dyn std::error::Error>> {
# let (git, next, seen) = (Git::new("."), "abc", "def");
let report = git.push(
    "origin",
    &[format!("{next}:refs/heads/lease")],
    &PushOptions::new().force_with_lease(ForceLease::at("refs/heads/lease", seen)),
)?;
let r = &report.refs[0];
if r.flag == PushFlag::Rejected {
    match r.rejection {
        // The lease check failed, another writer moved or deleted the ref at
        // the remote, or a create lost to another writer.
        Some(PushRejection::Stale | PushRejection::LockFailed | PushRejection::AlreadyExists) => {
            // fetch and retry
        }
        Some(kind) => {
            let info = kind.info();
            return Err(format!("{}: {} {} See {}", r.dst, info.message, info.hint, info.docs).into());
        }
        None => unreachable!("a rejected ref carries its rejection"),
    }
}
# Ok(())
# }
```

A rejected ref is not an `Err`, so a caller that ignores the report misses
it: check `flag`, or `report.refs.iter().any(|r| r.flag == PushFlag::Rejected)`.
`PushOptions` takes `atomic`, `delete` and `force_with_lease`: a `ForceLease`
(`ForceLease::at(ref, sha)`, or `ForceLease::absent(ref)` for a create-only
push), a `Vec` of them for one lease per ref, or `ForceWithLease::Unpinned`
for the unsafe bare flag. `force_with_lease_arg(&lease)` spells the argument
for display. `flag` is git's status character (`PushFlag::as_char`): `' '`
fast-forward, `'+'` forced, `'-'` deleted, `'*'` new, `'!'` rejected, `'='`
up to date. A failure that reaches no ref is still an `Err` with the
classified failure: an unknown remote, auth, network, TLS, a refspec that
matches nothing, or a local pre-push hook.

`rejection` is read from the reason text, never from the local git version,
because a `[remote rejected]` reason is written by the remote's git. The
wording has changed across versions; the TypeScript twin's README has the
table of wordings, and both twins read them alike. The `cannot lock ref
'<ref>': …` line a remote prints on stderr is the ref's `detail`; with several
push URLs, a ref's lines go to its rejected entries in order. `(failed to
update ref)` alone is never read as a race.

The [conformance suite](../../conformance/typed-git/README.md)'s `push_report`
section replays output recorded from real git (the twin's recordings: git
2.47.3, from before the 2.51 rewording, and git 2.56.0). Every version must
read the same way.

### Rejection reference

`PushRejection::info()` holds, for every value, a one-line `message`, an
`explanation`, a `hint` and a `docs` link into git's own manual
(`PushRejection::ALL` lists them). Each one in brief, with the same link:

**`stale`**: the remote ref is not where the lease expected it. Someone
pushed since you looked; a create-only lease fails this way when the ref
exists. Fetch, look at what changed, and push again with the new expected
value.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`non-fast-forward`**: the push would discard commits on the remote, and was
not forced (also `fetch first` and `needs force`). Fetch and integrate, or
force with a pinned lease.
[git-push: note about fast-forwards](https://git-scm.com/docs/git-push#_note_about_fast_forwards)

**`tag-exists`**: the tag is already on the remote, and git does not move a
tag unless forced. A retry fails the same way.
[git-push: push rules](https://git-scm.com/docs/git-push#_push_rules)

**`already-exists`**: another push created the ref first.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`ref-conflict`**: ref names are paths, so `refs/heads/x` and
`refs/heads/x/child` cannot both exist. Nothing raced.
[git-push: output](https://git-scm.com/docs/git-push#_output)

**`lock-failed`**: the lease check passed, but another push moved or deleted
the ref at the remote before it was updated. Treat it like a stale lease.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`hook-declined`**: a `pre-receive` hook refused the whole push, or an
`update` hook this ref. The hook's message is in the `remote:` lines on
stderr.
[githooks: pre-receive](https://git-scm.com/docs/githooks#pre-receive)

**`atomic-failed`**: with `--atomic` the remote updates every ref or none;
another ref in the report carries the cause.
[git-push: --atomic](https://git-scm.com/docs/git-push#Documentation/git-push.txt---atomic)

**`other`**: a reason this library does not classify, kept verbatim in
`raw_reason` and `detail`: a stale lock file, an unwritable refs directory,
or settings such as `receive.denyCurrentBranch`.
[git-push: output](https://git-scm.com/docs/git-push#_output)

## Remote URLs

```rust
use typed_git::{parse_git_url, parse_remote_repo, read_remote_with, same_repo, RepoCoordinate};

let info = parse_git_url("acme/widgets#v1").unwrap();
assert_eq!((info.kind.as_str(), info.committish.as_deref()), ("github", Some("v1")));

let repo = parse_remote_repo("git@gitlab.com:group/sub/app.git").unwrap();
assert_eq!((repo.host.as_str(), repo.owner.as_str()), ("gitlab.com", "group/sub"));

// An SSH config alias, resolved. `read_remote` asks `ssh -G` instead.
let work = |alias: &str| (alias == "github-work").then(|| "github.com".to_string());
let remote = read_remote_with("git@github-work:Acme/Widgets.git", &work).unwrap();
let wanted = RepoCoordinate { owner: "acme".into(), repo: "widgets".into(), host: None };
assert!(same_repo(&RepoCoordinate::from(&remote), &wanted));
```

- `parse_git_url` reads GitHub, GitLab, Bitbucket, Sourcehut and gist
  references as npm's `hosted-git-info` does, quirks included, so both twins
  read a remote alike.
- `parse_remote_repo` reads any clone URL into `host`, `owner` and `repo`,
  with the host lower-cased and `ssh.github.com` read as `github.com`.
- `git_ssh_url` gives a known host's scp-style SSH clone URL, and
  `parse_repo_ref` reads any reference a person might paste (a clone URL,
  `owner/repo`, a pull request or file page) into a `RepoRef` with one
  clone URL, `CloneProtocol::Https` or `Ssh` for input that names none.
- `read_remote` asks ssh (from the home directory, with a 5 s limit) only for
  an SSH remote that is not on `github.com`, and only for a host that is a
  plain host name, so no shell syntax reaches ssh's config.

## Checkouts without git

```rust
use typed_git::{DiscoverCheckoutsOptions, checkout_root, scan_for_checkouts};

let dir = tempfile::tempdir().unwrap();
std::fs::create_dir_all(dir.path().join("org/app/.git")).unwrap();
let scan = scan_for_checkouts(dir.path(), DiscoverCheckoutsOptions::new().max_depth(2));
assert_eq!(scan.checkouts, [dir.path().join("org/app")]);
assert_eq!(checkout_root(dir.path().join("org/app/src/main.rs")), Some(dir.path().join("org/app")));
```

The walk stops at a checkout, stops at `max_depth` (3 by default) and warns
once on stderr past 10,000 directories. It does not enter a directory whose
name starts with a dot, but returns one that is itself a checkout, such as a
clone of an owner's `.github` repository.

`resolve_git_dirs(dir, &opts)` reads a checkout's git directory and common
directory from files, as git's `setup.c` does: whether `.git` is a folder or
a `gitdir:` link, a linked worktree's `commondir`, a pruned record's common
directory inferred from its path, and whether the record's back-link still
names this checkout. `ResolveGitDirsOptions::fs` reads through your own
`GitDirsFs`. The default, `StdGitDirsFs`, reports a missing path as `None`
(or `false`) and fails on any other error, `realpath`'s included: a
back-link that is a symbolic-link loop is an `Err`, not a back-link that
names another tree.

```rust
use typed_git::{CommonDirSource, ResolveGitDirsOptions, resolve_git_dirs};

let dir = tempfile::tempdir().unwrap();
std::fs::create_dir_all(dir.path().join(".git")).unwrap();
let dirs = resolve_git_dirs(dir.path(), &ResolveGitDirsOptions::new())
    .unwrap()
    .unwrap();
assert_eq!(dirs.git_dir, dir.path().join(".git"));
assert_eq!(dirs.common_dir_source, CommonDirSource::Itself);
assert_eq!(dirs.main_checkout.as_deref(), Some(dir.path()));
```

## Environment helpers

- `git_config_env(entries)` returns the `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`
  and `GIT_CONFIG_PARAMETERS` variables that add config to a git that a
  process you do not control will run, appended to the ones it inherits.
- `hooks_off_env()` is that for `core.hooksPath=/dev/null`.
- `WithoutRepositoryVars` wraps a runner and removes `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE` and the other `REPOSITORY_VARS` from
  each call, so a git hook's environment does not redirect the client.

## Testing

With the `testing` feature, `typed_git::testing` makes throwaway
repositories: `make_git_fixture`, `make_origin_and_checkout` and
`make_bare_and_worker`. Each commits under the pinned `IDENTITY` and is
removed when dropped. Each repository it makes sets `commit.gpgsign=false`
and `core.autocrlf=false` in its own config, so a file git checks out reads
back as committed, on Windows too; a clone a test makes itself still takes
the machine's `core.autocrlf`. For unit tests without git, give the client a
command-seam `FakeRunner` and pin the version with `with_git_version`.

## From the TypeScript twin

The client follows `@osdlc/typed-git` method for method, in Rust's idiom:
`git.try.x()` is `git.x()` returning `Result`, `git.soft.x()` is
`git.x().soft()`, and there is no async client; see
[docs/guide/from-typescript.md](docs/guide/from-typescript.md).

## Platforms

Linux, macOS and Windows. The client runs `git` through a command-seam
runner. Paths keep their exact bytes on Unix; elsewhere
bytes that are not UTF-8 are replaced, and the client turns git's `C:/x`
into `C:\x`. CI runs the tests on all three.

On Windows, `std::fs::canonicalize` answers the verbatim form, `\\?\C:\x`.
The client passes a path to git as it is given, and git does not take that
form everywhere: `worktree_add` to it fails with "could not create leading
directories". Pass the usual `C:\x` form: drop the `\\?\` prefix, or use a
crate such as `dunce`.

Minimum supported Rust version: 1.89, the MSRV of the workspace this crate is
built in.

## When not to use it

- You cannot rely on a `git` binary being installed. Use `gix` or `git2`.
- You need many git calls per second. Each verb spawns a process.
- You need git's objects in process (walking history, reading packfiles
  without a process per question). This crate runs git's commands; its
  plumbing verbs (`hash_object`, `mktree`, `cat_file_batch`) still spawn
  git.
- You need async. Every call blocks until git exits; run it on a blocking
  thread from async code.

## Compared with other crates

| | `typed-git` | `git2` | `gix` | `std::process::Command` |
|---|---|---|---|---|
| Needs a `git` binary | yes | no | no | yes |
| Native or C dependency | no | libgit2 | no | no |
| Same behaviour as the user's git, config and hooks | yes | no | partly | yes |
| Typed results | yes, for the verbs it has | yes | yes | no |
| Path-limited commit and revert in one call | yes | build it | build it | build it |
| Surface | git's commands, verb by verb | large | large | none |

This comparison is from each crate's documentation. Pick `git2` or `gix` when
you need a library git. Pick this crate when you already run the `git` binary
and want its behaviour with typed results.

## Stability

The crate is on 0.x. A breaking change ships only in a new 0.x minor release,
with an entry in the [changelog](CHANGELOG.md).

- `GitFailureKind`, `GitFeature`, `ConfigScope`, `Worktree` and
  `UnsupportedGit` are `#[non_exhaustive]`: a later release adds a kind, a
  feature, a scope or a field without a breaking change. The URL and
  coordinate structs (`GitHostInfo`, `RemoteRepo`, `RemoteCoordinate`,
  `RepoCoordinate`) are plain data you can build.
- The `<Method>Options` structs are built with `new()` and their setters,
  so a later release can add an option without a breaking change.

## Version numbers and the TypeScript package

The TypeScript package `@osdlc/typed-git` covers the same ground. One
version number means the same functional level in both, with differences in
idiom per language. From 0.25.0 this crate takes the TypeScript minor: the
client, its verbs, its failure model, the version probe and the URL, remote
and checkout helpers match 0.25. What one side has and the other does not is
listed in [docs/guide/from-typescript.md](docs/guide/from-typescript.md).

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
