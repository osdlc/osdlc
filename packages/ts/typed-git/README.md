# @osdlc/typed-git

A typed wrapper around the `git` command line for TypeScript, in a synchronous
and an awaitable form. Each verb declares which exit codes mean "not there"
for it, and every other failure throws. `git.try.*` returns the failure
instead of throwing, and `raw()` skips the checks. You can replace what runs
git.

Use it when a Node or Bun program needs to ask git questions and act on typed
answers, without parsing porcelain output by hand. It runs the `git` binary, so
it does not fit a browser, and it is not an implementation of git.

## Install

```sh
npm install @osdlc/typed-git
```

`pnpm add @osdlc/typed-git` and `yarn add @osdlc/typed-git` work too.

The package is ESM only. It needs Node `^22.22.2 || ^24.15.0 || >=26.0.0`, the
range its dependency `hosted-git-info` needs, and a `git` executable on
`PATH`. Its types use the global `AbortSignal`, so a project needs
`@types/node` or the DOM lib.

## Runtimes and platforms

Node.js, on macOS, Linux and Windows. CI runs the tests and the built package
on Linux and macOS, on Node 22, 24 and 26. It also runs the tests on Windows,
on Node 22 and 24, but a failure there does not block a change or a release.

It needs git 2.34 or later, the git of Ubuntu 22.04 LTS. See [Git versions](#git-versions).

The tests run on Vitest under Node. Bun is not a tested runtime for consumers.

## Git versions

The supported floor is git 2.34, the git of Ubuntu 22.04 LTS. CI tests the
git that the GitHub-hosted runners ship. On 2026-10-20 that was git 2.55.0 on
`ubuntu-latest` (Ubuntu 24.04) and git 2.56.0 on `macos-latest` (macOS 26), as
the checkout step logs it. An `old git` job also runs this package's tests,
and pr-update's, trust-repo's and ecosystem's, on git 2.34 on Ubuntu 22.04, so the floor
and the fallbacks below run against a real git. The behaviour tables below
were measured against git 2.50.1.

Every flag typed-git passes unconditionally is in git 2.34. A few features are
newer, and one table (`GIT_FEATURES`, in `src/features.ts`) lists them:

| Feature | Needs git | Used by | On an older git |
| --- | --- | --- | --- |
| `merge-tree --write-tree` | 2.38 | `mergeTree` | throws `unsupported-git` |
| `merge-tree --merge-base` | 2.40 | `mergeTree({ mergeBase })` | throws `unsupported-git` |
| `worktree list -z` | 2.36 | `worktrees` | newline-split `worktree list --porcelain`: a path with a newline breaks it, and a lock reason comes back C-quoted |

A verb that uses one of these runs `git --version` first, once per runner,
and caches the answer. A client that never calls such a verb never runs it.
`git.version()` (and `await asyncGit.version()`) returns the same parsed
version: `{ major, minor, patch, text }`, where `text` keeps a vendor suffix
such as `2.39.3 (Apple Git-146)` or `2.45.1.windows.1`.

The answer is cached per runner and per effective `PATH` (the call's `env`
over the client's over the process's; `PATHEXT` too on Windows), because the
default runner runs whichever `git` that `PATH` finds. The probe runs in the
OS temp directory, so a missing cwd cannot fail it; the verb itself still
runs in its own cwd. A failed probe is not cached, and its failure names the
verb that asked (`git worktree: …`), not `--version`.

`AsyncGit` callers that probe at the same time share one probe. It runs with
no caller's `signal` and a fixed 15 s limit. Each caller waits under its own
`timeoutMs` and `signal`, so one that gives up rejects alone. The sync client
probes under the call's `timeoutMs` (15 s at most). Either way the first gated
call can take up to the probe's time plus its own `timeoutMs`.

The `gitVersion` option pins the version instead: `new Git(cwd, { runner,
gitVersion: "2.55.0" })`, or `cliBackend({ runner, gitVersion: "2.55.0" })`.
It takes a version string, either `"2.55.0"` or a whole
`"git version 2.39.3 (Apple Git-146)"` line. Gated verbs then use it and
never run `git --version`, `version()` returns it, and `at()` keeps it. An
unparsable value throws a `RangeError` when the client or backend is built.
It is the way to put a fake runner behind a gated verb, and to test either
side of a feature.

On a git older than a feature, a verb with a fallback runs it, and one
without fails as `unsupported-git` before git runs:

```ts
const r = git.try.mergeTree("main", "topic");
if (!r.ok && r.error.kind === "unsupported-git") {
  // r.error.message: "merge-tree --write-tree needs git 2.38 or later; found 2.34.1."
  // r.error.unsupported: { feature, needs, have }
}
```

Below 2.34 every one of these verbs fails that way, with the feature
`typed-git`, and no fallback is tried. Verbs that need no newer feature run
on any git without a version check. A backend other than `cliBackend` has no
git version, so `AsyncGit` checks nothing for it; it answers or rejects each
request itself.

## Stability

The package is on the 0.x line. A breaking change ships only in a new minor
release, with a CHANGELOG entry that starts with `Breaking:`.

- `Git`, `AsyncGit`, `cliBackend`, the verbs, `git.try`, `git.soft`, the
  URL, remote-matching and checkout helpers, and `./testing` are stable in
  0.x.
- `GitBackend`, `GitRequest`, `GitResults` and `partialBackend` are
  experimental. Each new verb adds a request kind, so a minor release can
  break a backend written as an exhaustive `switch`. Use `partialBackend`
  rather than an exhaustive switch. Their TSDoc carries `@experimental`.

## Similar packages

- [simple-git](https://www.npmjs.com/package/simple-git) wraps the CLI with
  promises. It has no synchronous form and a different failure contract.
- [isomorphic-git](https://www.npmjs.com/package/isomorphic-git) is git in
  pure JavaScript. It needs no `git` binary and runs in browsers.
- [nodegit](https://www.npmjs.com/package/nodegit) binds libgit2 and needs a
  native build.
- [@effected/git](https://www.npmjs.com/package/@effected/git) wraps the CLI
  for programs built on Effect.

This package exists for plain TypeScript callers that want a synchronous form,
typed results and a declared absence value per verb.

The Rust crate [`typed-git`](https://crates.io/crates/typed-git) is this
package's twin. The two share one version line: the same minor means the same
behaviour, and patch releases are independent. Their APIs differ.

## Quick look

```ts
import { Git, AsyncGit } from "@osdlc/typed-git";

const git = new Git(process.cwd());

git.currentBranch();             // "main", or null when detached
git.configGet("no.such.key");    // null — an unset key is an answer
git.worktrees();                 // Worktree[] — throws outside a repository
git.commit({ message: "feat" }); // throws FailureError on a non-zero exit

const r = git.try.worktrees();   // Result<Worktree[], GitFailure>

const asyncGit = new AsyncGit(process.cwd());
await asyncGit.currentBranch();
```

Runnable examples, one per verb family, are in the
[`examples/` folder](https://github.com/osdlc/osdlc/tree/main/packages/ts/typed-git/examples)
of the repository. They are not part of the published package.

## Two clients, one surface

`Git` is synchronous and always runs the `git` CLI. That is on purpose. Git
calls run one after another gain nothing from being awaited, and a
synchronous client does not force its callers to be async.

`AsyncGit` has the same methods and returns promises. Use it when the caller
is a server that must not block, when calls run concurrently, or when git
should come from something other than a subprocess.

Both use the same verb table, which holds the one definition of a verb's argv
and parser. Each client still passes a call's options to the verb itself, and
writes a few helpers. The tests run the two clients side by side against a
recording runner and compare their argv.

## Absence is an answer; failure is not

A declared absence returns a value. Everything else throws. `try` returns
the failure instead of throwing. `raw` skips the checks.

Every verb names the exit codes that mean "asked and answered: not there" for
that verb. `config --get` exits 1 for an unset key. `check-ignore` exits 1
for "none of these are ignored". `merge-base` exits 1 for unrelated
histories. Those return the absence value: `null`, `[]` or `false`. Any other
non-zero exit throws the classified failure, which carries the argv and the
full result.

| | on a declared absence | on anything else |
| --- | --- | --- |
| **`git.verb()`** | the absence value — `null`, `[]`, `false` | throws the classified failure |
| **`git.try.verb()`** | `{ ok: true, value }` | `{ ok: false, error: GitFailure }` |
| **`git.raw(argv)`** | the raw `CommandResult`; you decide | the same |

Why it matters: a check that runs `status --porcelain` outside a repository
gets a throw, not `[]`. So it cannot report a clean tree when git could not
look.

`git.try.*` is for callers that must tolerate failure, such as a hook that
must not break a commit, or an endpoint that must always answer:

```ts
const r = git.try.topLevel();
if (!r.ok) { console.error(r.error.detail); return; }
use(r.value);
```

The error is a `GitFailure`: a `Failure` from `@osdlc/result` with a `kind` to
branch on, a one-line `message` and a `hint` for a person (`describe(error)`
joins them), git's own output in `detail`, the `argv` and `exitCode`, and the
`CommandFailed` it was read from in `cause`. An `unsupported-git` failure has
no `cause`, because git did not run; it carries `unsupported` instead. When
a parse failed on one line of git's output, as `worktreePrune({ strict: true })`
does, `unreadable` is that line, so the caller can report it without reading
the output again.

The methods that throw (`git.push()` and the rest) throw the same failure,
wrapped in a `FailureError` (`error.failure`). So a CLI that reports a thrown
failure, such as `runMain` from `@osdlc/cli-tool`, shows "The remote refused
the credentials" and exits 23 for a signed-out `git push`, as it does for a
read. The thrown `message` names the command (`git push: The remote refused
the credentials. …`). `failure.message` is the bare sentence.
`describeGitFailure(failure)` builds the same `git <verb>: <message> <hint>`
line for a failure from `git.try.*`.

| `kind` | When | `message` / `hint` |
| --- | --- | --- |
| `not-installed` | git is not on `PATH` | `` `git` is not installed or not on PATH. `` / `Install git from https://git-scm.com.` |
| `not-a-repo` | stderr says `not a git repository` | `This is not a git repository.` / ``Run it inside a git repository, or create one with `git init`.`` |
| `no-remote` | `No such remote`, or `'x' does not appear to be a git repository` | `The remote 'x' does not exist.` (or `… does not exist or is not a git repository.`) / ``List the remotes with `git remote -v`.`` |
| `remote-unreachable` | `Could not read from remote repository`, `Could not resolve host`, `unable to access` a URL with no HTTP status (a refused connection, a timeout) | `The remote could not be reached.` / `Check your network connection and the remote URL.` |
| `not-authenticated` | `Authentication failed`, `Permission denied (publickey)`, `could not read Username`, `unable to access` with HTTP 401 or 403 | `The remote refused the credentials.` / `Check that you are signed in to the host, or that your SSH key is added.` |
| `not-found` | `unable to access` with HTTP 404 | `The remote repository was not found, or you cannot see it.` / `Check the remote URL, and that your account can see the repository.` |
| `tls` | `unable to access` with `SSL certificate problem` | `The remote's TLS certificate could not be verified.` / `Check the system clock and CA certificates, or the remote's certificate.` |
| `unsupported-git` | the local git is older than the verb needs (see [Git versions](#git-versions)); git did not run, so there is no `cause` | `merge-tree --write-tree needs git 2.38 or later; found 2.34.1.` / `Upgrade git to 2.38 or later from https://git-scm.com.` |
| `not-executable`, `bad-cwd`, `timeout`, `output-cap`, `signal`, `aborted`, `spawn` | as in `@osdlc/command-seam` | command-seam's message, no hint |
| `exit` | any other non-zero exit | git's first stderr line |

The patterns are git's English messages. Under another locale git's words
differ and the failure is a plain `exit` with git's own line, never a wrong
kind. `classifyGitFailure(commandFailed)` makes the same classification for a
`CommandFailed` you caught yourself.

`git.try.*` covers every method, on both clients. Two rules apply. It catches
a thrown git failure and nothing else, so a `TypeError` still propagates. And
a declared absence is `{ ok: true }`, because absence is an answer.

`git.soft.*` is for the narrower case where "could not ask" and "nothing
there" are the same answer to the caller. Each verb that returns `null`, `[]`
or `false` for absence returns that same value when git fails instead of
throwing:

```ts
const sha = git.soft.resolveRef(name);      // string | null — null on a broken repo too
const dirty = git.soft.statusPorcelain();   // string[] — [] on a broken repo too
```

It is short for `const r = git.try.resolveRef(x); return r.ok ? r.value : null`.
Verbs whose absence is not `null`, `[]` or `false` have no soft form: the
outcome verbs such as `merge`, and `checkIgnore`, `aheadBehind` and `diffText`,
plus every mutation that returns nothing, and `configRemoveSection`. Use `try`
for those. `configUnsetAll`, `worktreePrune`, `revertOnly` and `pushUpstream`
write and do have one, so their fallback also means "the write failed".
Boolean verbs fall back to `false`, which also means "could not ask".
`soft.isDirty` reads a broken repo as clean, so do not base a destructive
action on it. `soft` catches a thrown git failure only, like `try`. One table (`./soft.ts`, checked against both
clients) defines it for `Git` and `AsyncGit`.

### Exit 128 means two things in git

For `show` and `log`, git uses exit 128 both for "that path/ref is not in the
tree" and for "this is not a repository". So `showAtRev` and `logSubject`
must declare `absent: [128]`, and for those verbs absence and breakage look
the same. This contract cannot separate them there.

Nine verbs declare 128 as absence: `showAtRev`, `fileBytesAt`, `topLevel`,
`gitCommonDir`, `gitDir`, `symbolicRef`, `logSubject`, `objectExists` and
`configRemoveSection`. `try` and `soft` behave the same, because 128 is a
declared absence there: `git.try.logSubject("HEAD")` outside a repository is
`{ ok: true, value: null }`, not a failure. The contract reduces these cases.
It does not remove them.

When a missing file is an error rather than an answer, use
`showAtRevChecked(rev, path)`. It runs the same `show` and declares no
absence, so a missing path throws the classified failure instead of reading as
`null`.

Where the difference matters, probe with `hasHistory()` first:

```ts
// false = unborn HEAD; true = there is history; a throw = the store is broken.
if (!git.hasHistory()) return [];
const subject = git.logSubject("HEAD");     // a 128 here is now real breakage
```

Do not use `objectExists("HEAD")` for this. It treats both of git's "no"
codes as `false`, which is right for "does this name resolve?" and wrong for
"does this repo have history?". Measured against real stores, `cat-file -e
HEAD` exits 128 on an empty repository, 1 on a dangling HEAD ref, and 128
with the object directory removed. So `objectExists` answers `false` for all
three, and a corrupt store reads as "nothing here yet". `hasHistory()` calls
`resolveRef("HEAD")`, which separates them: 1 (→ `null`) for unborn, 0 for a
dangling ref, 128 (→ throw) for a missing object store.

## Paths come back NUL-split

`lsFiles`, `lsTree`, `diffNameOnly`, `diffNameStatus` and `diffTree` always
pass `-z`. git's default output quotes a path containing a space, a quote or
a non-ASCII byte (`"docs/a b.md"`), and a caller splitting on newlines reads the
quotes as part of the name. There is no option to turn this off.

`diffNameStatus` and `diffTree` return `{ status, path, from? }` rows. The
status token is verbatim: `R100`, not `R`. A rename or copy reports its
destination in `path` and its source in `from`. `from` is absent on every
other status:

```ts
git.diffNameStatus({ cached: true });
// [{ status: "R100", path: "docs/renamed.md", from: "docs/a.md" },
//  { status: "A", path: "new.txt" }]
```

That record is three NUL fields (`R100`, old path, new path) where every other
record is two. A split written by hand often gets this wrong.

`lsTree` is `-z` for the same reason, and returns
`{ mode, type, sha, sizeBytes, path }` rows. `sizeBytes` is set only for a blob
under `{ long: true }`; a tree or submodule reports `null`, because `--long`
prints `-` there and a fabricated `0` would be worse than nothing.

## Diff output and the user's git configuration

`diffText` and `diffAddedFile` return a plain unified diff with `a/` and `b/`
prefixes and, by default, three lines of context. Both always pass `--no-color`,
`--no-ext-diff`, `--no-textconv`, `--src-prefix=a/`, `--dst-prefix=b/`,
`--no-relative`, `--submodule=short`, `--inter-hunk-context=0` and
`--unified=3`, and both remove `GIT_DIFF_OPTS` from git's environment.
`context: n` changes the last flag to `--unified=<n>`, so `diffText` with
`context: 0` gives the changed lines alone. `diffAddedFile` takes `context` too,
so a caller can pass the same options to both verbs, but it changes nothing
there: a diff from `/dev/null` is one all-added hunk with no context lines.
`diffText` also takes `findRenames: true` (`-M`), which reads a moved file as
one rename patch whatever `diff.renames` says. It also turns
`diff.renames=copies` off, so a new file that copies a changed one is a plain
add, not a `copy from`/`copy to` patch.

### Two paths, no repository needed

`diffNoIndex(a, b, opts)` diffs two files or directories on disk with
`git diff --no-index`, inside a repository or outside any. It passes the same
pinned flags, so the text is as plain. git exits 1 when the two differ, and
that is the answer, not a failure:

```ts
const git = new Git("/tmp/compare"); // any directory, repository or not
git.diffNoIndex("old.txt", "new.txt"); // '' when the same, else the patch
git.diffNoIndex("old", "new", { context: 0, findRenames: true }); // two directories
git.diffNoIndex("old.txt", "new.txt", { numstat: true }); // '1\t1\told.txt => new.txt\n'
```

It takes `context`, `binary` and `findRenames` as `diffText` does, or
`stat: true` or `numstat: true` for git's summary in place of the patch (not
with `context` or `binary`, which make a patch). A path git cannot read throws
the classified failure. A path that is exactly `-`, which git reads as stdin,
throws a `TypeError`; pass `./-` for a file named `-`.

So `color.ui`, `color.diff`, `diff.external`, a `diff.<driver>.command` or
textconv driver, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix`,
`diff.dstPrefix`, `diff.relative`, `diff.submodule`, `diff.context`,
`diff.interHunkContext` and `GIT_DIFF_OPTS` do not change the text, and none
of them stops `git apply` taking it.

Other settings still change the text:

- rename detection: `diff.renames`, unless `findRenames` is set, and
  `diff.renameLimit`, past which git stops looking for renames and only warns
  on stderr;
- `diff.algorithm`, which changes which lines read as changed, and so the line
  counts, not just the layout;
- `diff.indentHeuristic`, which moves where a hunk starts;
- `diff.ignoreSubmodules` and `submodule.<name>.ignore`, which can hide a
  submodule change;
- `core.quotePath`: with `false`, a non-ASCII path is printed raw, not
  C-quoted;
- `diff.orderFile`, which changes the order of the files;
- `diff.suppressBlankEmpty`, under which a blank context line loses its
  leading space;
- `core.abbrev`, which changes the length of the hashes on the `index` line;
- a `diff.<driver>.xfuncname`, which changes the function name after `@@`;
- a `-diff` or `binary` attribute, which prints `Binary files … differ` in
  place of a patch (`binary: true` writes a binary patch instead);
- clean filters and end-of-line conversion (`core.autocrlf`, and the `text`,
  `eol` and `filter` attributes), which change the working-tree content git
  compares.

`diffNameStatus` passes `--no-relative`, so its paths are relative to the
repository root and cover the whole repository when the cwd is below the
root. It passes `--no-color` as a guard: git does not colour that output.

`diffNameStatus` and `diffNameOnly` pin rename detection: they always pass
`--find-renames` (or `--find-renames=<n>%` with `renameThreshold`), or
`--no-renames` with `noRenames`, so `diff.renames=false` or
`diff.renames=copies` in the user's config does not change the records.
`ignoreSubmodules` (`"none"`, `"untracked"`, `"dirty"` or `"all"`) passes
`--ignore-submodules=<when>` over each submodule's own `ignore` setting;
without it, that setting decides.

`diffNameOnly`, `diffStat` and `diffCheck` still follow `diff.relative`. From
a folder below the root their paths are relative to that folder and changes
outside it are left out, so their paths can differ from `diffNameStatus`'s.
`log` with `nameStatus` or `numstat` follows it too. `hasStagedChanges` passes
`--no-relative`: it answers for the whole repository.

`log`, `logLines`, `logOneline`, `logSubject` and `reflog` pass
`--no-show-signature`, so `log.showSignature` puts no signature check into
their text.

These verbs follow the user's colour setting. Under `color.ui=always` their
output holds escape codes: `diffStat`, `diffCheck`, `log` and `logLines` with
no `format`, and `grep` without `noColor`. Verbs that read a fixed machine
format, such as `diffNameOnly`, `diffTree`, `statusPorcelain`,
`statusEntries`, `branches` and `worktrees`, get no escape codes: git does not
colour that output.

## Exit codes that are answers

Two verbs carry their answer in the exit code rather than in stdout. Both are
here because a caller reading `exitCode` by hand often gets them wrong:

```ts
git.grep("TODO|FIXME", { extendedRegexp: true, lineNumber: true });
// [] when nothing matched — `git grep` exits 1 for "no matches", and a
// caller that treats non-zero as failure turns every clean scan into an error.
// 128 (not a repository, an unbalanced regex) and 129 (usage) still throw.

git.isAncestor(sha, "origin/main");
// false only when git said so (exit 1) — diverged or unrelated histories
// alike. A rev that does not resolve exits 128 and THROWS, because "not an
// ancestor" is usually the answer that lets a caller delete something.
```

An exit code only answers when git produced it. A `git` missing from PATH, a
timeout kill or an abort leaves the runner with no exit code of its own to
report. Every verb throws the classified failure there. None of them reads
that as "no matches" or "no such key".

`aheadBehind` is here for a different reason: it owns a field order that is
easy to invert. `rev-list --left-right --count base...tip` prints the left
count first, and left is `base`. So that number is behind, not ahead.

```ts
git.aheadBehind("origin/main", "HEAD"); // { ahead: 2, behind: 1 }
```

Two more cases exit 0 with empty output rather than an error: `diffTree` on
a root commit reports nothing unless you pass
`{ root: true }`, and a `grep` pathspec that matches no file is
indistinguishable from "no matches".

`diffTreeNumstat(rev, opts)` is the line-count version of `diffTree`, with the same
options except `findRenames`, which it ignores, and rows of
`{ path, linesAdded, linesDeleted }` (`null` counts for a binary file). Two
verbs rather than one option, because git rejects `--numstat` together with
`--name-status`.

`diffCheck` reports findings through its exit code, so it declares exits 1 and
2 as absence. Findings come back as a value, not a throw:

```ts
git.diffCheck();
// { ok: true, output: "" } when the unstaged diff is clean
// { ok: false, output } on a finding — output is git's report, for example
// a line ending in "trailing whitespace."
```

## Merging: a conflict is a value

`merge`, `rebase` and `rebaseContinue` are the verbs where a non-zero exit is
the answer you asked for. They declare exit 1 as absence and hand back an
outcome:

```ts
const out = git.merge("origin/main");
switch (out.status) {
  case "clean":    return out.fastForward ? "ff" : "merged";
  case "conflict": return resolve(git.lsFilesUnmerged());
}
// git refusing to merge at all still throws.
```

The exit code alone cannot carry this. Measured against git 2.50.1:

| | exit |
| --- | --- |
| `merge`, conflict | `1` — stdout carries the report |
| `merge`, unknown ref | `1` — **stdout empty** |
| `merge`, clean, commit refused by a hook | `1` — stdout may say `Auto-merging` |
| `merge`, would overwrite local edits | `2` |
| `merge`, merge already in progress | `128` |
| `merge`, unrelated histories | `128` |
| `rebase`, conflict | `1` |
| `rebaseContinue`, the next commit would overwrite an untracked file | `1` — stdout names the last commit |
| `rebaseContinue`, an unstaged change to a tracked file | `1` — stdout says `You must edit all merge conflicts` |
| `rebase`, index already unmerged | `1` — stdout says `<path>: needs merge` |
| `rebase`, unknown ref | `128` |
| `merge` / `rebase --abort`, none running | `128` |
| `merge-tree`, conflict | `1` — stdout carries the tree and paths |
| `merge-tree`, unmergeable name | `1` — **stdout empty** |
| `merge-tree`, unrelated histories | `128` |

A ref git cannot resolve exits 1, exactly like a conflict. What separates
them is a line of git's conflict report on stdout: `CONFLICT (…)`, `Automatic
merge failed`, or `<path>: needs merge` before `You must edit all merge
conflicts`.
Without one, exit 1 throws. After a hook refused the commit of a clean merge,
the merge is still in progress, and `mergeAbort()` undoes it.

`conflicts` on the outcome is that report, so treat it as a summary:
rename/rename and rename/delete have no parseable form in it.
`lsFilesUnmerged()` is the authoritative list. Its stage detail is also what
tells the shapes apart: all of 1/2/3 is both-modified, 1+3 is we-deleted, 1+2
is they-deleted, 2+3 with no base is add/add. A resolver that assumes
both-modified deletes files.
For the paths alone, `diffNameOnly({ diffFilter: "U" })` is cheaper.

With git's rerere on, a conflict outcome also carries `rerereReplayed`, the
paths rerere says it resolved from a recorded resolution (its `Resolved
'<path>' using previous resolution.` line on stderr), when there are any.
Under `rerere.autoUpdate=false` such a path is still unmerged in the index,
so `lsFilesUnmerged()` cannot tell it apart, and neither can subtracting
`git rerere remaining`: a binary or `-merge` conflict rerere never tracks is
missing from that list too.

The list is git's words as printed, and git prints a path unquoted. A file
whose name holds a newline, anywhere in the conflict, can put a `Resolved`
line for another path on stderr. Before acting on `rerereReplayed`, read the
conflicted paths with `lsFilesUnmerged()` or `diffNameOnly({ diffFilter: "U"
})`, which use `-z`, and ignore the list when any of them holds a newline or a
carriage return. After `rebaseContinue`, check the paths that conflicted at
the rebase's earlier stops too. `--continue` prints rerere's `Recorded
resolution for '<path>'.` for the stop before, whose paths no longer
conflict, before it stops again.

`merge`, `rebase` and `rebaseContinue` run with `LC_ALL=C`, over the client,
backend and call `env`, so `status`, `fastForward`, `alreadyUpToDate` and
`conflicts` do not change with the caller's locale. They set
`GIT_MERGE_VERBOSITY=2` as well, git's default, since `merge.verbosity=0` can
leave the conflict report out. `push` sets `LC_ALL=C` for its
reasons, `worktreePrune` for its lines, `mergeBase` and `diffNoIndex` to tell
an `error:` or `fatal:` line, and `version` for its one line. Other verbs keep
the caller's locale.

One trap in `checkoutSide`: on a path that is not conflicted, git exits 0 and
does nothing. There is no error to catch, so take the path list from
`lsFilesUnmerged()` just before the call, not from an earlier one. An empty
path list returns without running git.

## Asking without checking out

`mergeTree` answers the same question as `merge` (would this merge, and where
would it conflict) against the object database alone. It uses no index, no
checkout and no worktree, so it needs no clean tree to run in and leaves
nothing to clean up:

```ts
const out = git.mergeTree("main", "origin/topic");
if (out.status === "clean") {
  // `out.tree` is a real object: build the merge commit from it and push,
  // without ever materializing a working copy.
}
```

This helps most when checking many branches. Predicting every open PR's merge
across a large repository takes seconds. Checking each one out to learn the
same thing takes minutes, and most of them merge cleanly anyway.

Two differences from `merge`. Its conflict list is authoritative: git names
the paths in a machine-readable section rather than in prose, so there is no
need to call `lsFilesUnmerged()` after it. And it takes
both sides as arguments rather than merging into the current branch, so
nothing depends on where `HEAD` happens to be.

## Writing a commit without a checkout

`hashObject`, `mktree`, `commitTree` and `updateRef` write a commit straight
into the object store and point a ref at it. The index, the working tree and
`HEAD` stay as they are, so a tool can keep data on a side branch while
someone works in the checkout:

```ts
const parent = git.resolveRef("refs/heads/data"); // null: no branch yet
const blob = git.hashObject(json, { write: true });
const tree = git.mktree([{ mode: "100644", sha: blob, path: "state.json" }]);
const commit = git.commitTree(tree, { parents: parent ? [parent] : [], message: "Save" });
git.updateRef("refs/heads/data", commit, { oldSha: parent });
```

`oldSha` is required. git moves the ref only while it still holds `oldSha`,
or, for `null`, only while it does not exist, so two writers cannot both
win. The one that loses gets a thrown failure (exit 128, `is at … but
expected …` or `reference already exists` in `detail`) and can re-read the
ref and try again. `mktree` takes one directory level: a subdirectory is an
entry with mode `040000` and the sha of a tree written before it.

Before git runs, `mktree` throws a `TypeError` for a name that git's fsck
reports, so a tool that builds names from data keys cannot write a tree a
host's push check rejects. That covers `.git` and the spellings NTFS and
HFS+ read as `.git`, such as `git~1`, `.git.` and `.git` with a zero-width
character inside, and a `.gitmodules` (or `gitmod~1`) that is not a file.
Each sha must name an object already in the store, except a submodule
(`160000`) commit: it lives in another repository, and git does not check
it. The
[orphan-commit example](https://github.com/osdlc/osdlc/tree/main/packages/ts/typed-git/examples/orphan-commit.ts)
runs the whole sequence.

## Pushing: a rejected ref is a value

`push` runs `git push --porcelain` and returns one result per ref, so a
lease that lost a race is an answer you can branch on, not stderr you grep:

```ts
const report = git.push("origin", `${next}:refs/heads/lease`, {
  forceWithLease: { ref: "refs/heads/lease", expect: seen },
});
const ref = report.refs[0];
// { src, dst, flag, summary, rawReason }, plus { rejection, detail } when flag is "!"
if (ref.flag === "!") {
  switch (ref.rejection) {
    case "stale":           // the lease check failed before anything was sent
    case "lock-failed":     // another writer moved or deleted it at the remote
    case "already-exists":  // a create lost to another writer
      return retry();
    default: {
      const info = PUSH_REJECTIONS[ref.rejection];
      throw new Error(`${ref.dst}: ${info.message} ${info.hint} See ${info.docs}`);
    }
  }
}
```

A rejected ref does not throw, so a caller that ignores the report misses it:
check `flag`, or `report.refs.some((r) => r.flag === "!")`. It takes a refspec
or a list, and `{ atomic, delete, forceWithLease }`, where `forceWithLease`
also takes one lease per ref. `flag` is git's status
character: `' '` fast-forward, `'+'` forced, `'-'` deleted, `'*'` new, `'!'`
rejected, `'='` up to date. A failure that reaches no ref still throws the
classified failure: an unknown remote, auth, network, TLS, a refspec that
matches nothing, or a local pre-push hook.

`rejection` is read from the reason text, never from the local git version,
because a `[remote rejected]` reason is written by the remote's git. The
wording has changed across versions:

| Case | git 2.53 / 2.54 | Older git | `rejection` |
| --- | --- | --- | --- |
| lease expects a sha the remote no longer holds | `[rejected] (stale info)` | same | `stale` |
| behind the remote, or the old or new value is not a commit | `(non-fast-forward)`, `(fetch first)`, `(needs force)` | same | `non-fast-forward` |
| existing tag | `[rejected] (already exists)` | same | `tag-exists` |
| another writer moved the ref after the lease check | `(incorrect old value provided)` | `(failed to update ref)` + `… but expected …` | `lock-failed` |
| another writer deleted it | `(reference does not exist)` | `(failed to update ref)` + `unable to resolve reference` | `lock-failed` |
| another writer created it first | `(reference already exists)` | `(failed to update ref)` + `reference already exists` | `already-exists` |
| `<ref>` beside an existing `<ref>/child` | `(refname conflict)` | `(failed to update ref)` + `'<ref>/child' exists; cannot create '<ref>'` | `ref-conflict` |
| a remote hook refused it | `(pre-receive hook declined)`, `(hook declined)` | same | `hook-declined` |
| a `.lock` file in the way, an unwritable refs directory | `(reference already exists)`, `(failed to update refs)` + `Unable to create '….lock'` | `(failed to update ref)` + the same | `other` |
| the other refs of a failed `--atomic` push | `[rejected] (atomic push failed)`, `[remote rejected] (atomic transaction failed)` | same | `atomic-failed` |

The "+ …" text is the remote's `cannot lock ref '<ref>': …` line. git prints
it on stderr, not on the ref line, and `detail` carries it for the ref it
names. With several push URLs, a ref's lines go to its rejected entries in
order. `(failed to update ref)` alone is never read as a race, because a ref
clash, an unwritable directory and a stale lock all end that way. One case
the text cannot settle: a 2.53 remote prints no detail line, so a stale
`.lock` there reads exactly like a lost create, `already-exists`. A 2.54
remote prints the detail, and that reads as `other`.

This table is the one list of wordings. `tests/push.test.ts` covers each
row, against real git or as a canned row in `CANNED`.

`tests/push-fixtures.test.ts` replays output recorded from real git, one file
per version under `tests/fixtures/push/`: today git 2.47.3, from before the
2.51 rewording, and git 2.56.0. Every file must read the same way. To add a
version, run `node tests/fixtures/push/record-push.mjs` with that git on
`PATH`; a new wording fails the test until `pushRejection` in `src/verbs.ts`
maps it, and this table gains the row.

### Rejection reference

`PUSH_REJECTIONS[rejection]` holds, for every value, a one-line `message`, an
`explanation`, a `hint` and a `docs` link into git's own manual. Each one in
brief, with the same link:

**`stale`**: the remote ref is not where the lease expected it. With
`--force-with-lease`, git compares the remote ref with the expected value
before sending anything; they differed, so someone pushed since you looked.
A create-only lease (`expect: null`) fails this way when the ref exists.
Fetch, look at what changed, and push again with the new expected value.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`non-fast-forward`**: the push would discard commits on the remote, and was
not forced. `fetch first` means this git does not have the remote commits at
all; `needs force` that one side is not a commit. Fetch and integrate, or
force with a pinned lease.
[git-push: note about fast-forwards](https://git-scm.com/docs/git-push#_note_about_fast_forwards)

**`tag-exists`**: the tag is already on the remote, and git does not move a
tag unless forced. A retry fails the same way. Push a new tag name, or force
the push if replacing the tag is intended.
[git-push: push rules](https://git-scm.com/docs/git-push#_push_rules)

**`already-exists`**: another push created the ref first: the remote found it
already there when it locked it. Fetch, look at what the other push created,
and decide whether to push again.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`ref-conflict`**: ref names are paths, so `refs/heads/x` and
`refs/heads/x/child` cannot both exist. Nothing raced. Pick a name that is
not a prefix or an extension of an existing ref, or delete the other ref.
git's manual has no page on this clash, so the link is to the output format.
[git-push: output](https://git-scm.com/docs/git-push#_output)

**`lock-failed`**: the lease check passed, but when the remote locked the ref
it no longer held the expected value, or no longer existed: another push won
a race at the remote. Treat it like a stale lease.
[git-push: --force-with-lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease)

**`hook-declined`**: a `pre-receive` hook refused the whole push, or an
`update` hook this ref. GitHub reports branch protection as `protected branch
hook declined`. The hook's own message is in the `remote:` lines on stderr.
[githooks: pre-receive](https://git-scm.com/docs/githooks#pre-receive)

**`atomic-failed`**: with `--atomic` the remote updates every ref or none.
This ref was fine on its own; another ref in the report carries the cause.
[git-push: --atomic](https://git-scm.com/docs/git-push#Documentation/git-push.txt---atomic)

**`other`**: a reason this library does not classify, kept verbatim in
`rawReason` and `detail`: a stale lock file or an unwritable refs directory
on the remote, or settings such as `receive.denyCurrentBranch` and
`receive.denyDeletes`.
[git-push: output](https://git-scm.com/docs/git-push#_output)

## `log` hands back bytes

```ts
const raw = git.log({ format: "format:%x1e%H%x1f%s", numstat: true });
```

`log` returns stdout unsplit and untrimmed. The format is yours, and callers
frame their own records with `%x1e` / `%x1f` or interleave `--name-status`
blocks. Splitting on newlines would cut those records in half. For a
one-record-per-line format, `logLines(opts)` is `log` plus that split.

It declares no absence code, on purpose. An empty repository exits 128, the
same code a corrupt one gives, so `log` on a store with no commits throws.
Check first, or use `try`:

```ts
if (git.hasHistory()) git.log({ format: "%H" });
const r = git.try.log({ format: "%H" });
```

### Selecting and excluding refs

`refSets` adds whole sets of refs as starting points, after `rev` and
`range`. `notRefs` lists revs to leave out. `notRefSets` leaves out whole sets of refs
with git's selectors, so you do not list them yourself:

```ts
// Commits on HEAD that no remote-tracking ref has: git log HEAD --not --remotes
git.logLines({ rev: "HEAD", notRefSets: { remotes: true }, format: "%h %s" });
// Only origin's: --not --remotes=origin
git.log({ rev: "HEAD", notRefSets: { remotes: "origin" } });
// Commits on HEAD or any local branch that no remote has:
// git rev-list --count HEAD --branches --not --remotes --
git.revListCount({ rev: "HEAD", refSets: { branches: true }, notRefSets: { remotes: true } });
```

`remotes`, `branches` and `tags` take `true` for every ref of the kind, or a
pattern; `glob` takes a list of patterns under `refs/`. A pattern with no `?`,
`*` or `[` matches as a prefix, as git reads it. An empty pattern throws a
`TypeError`. `refSets` come before the `--not`; `notRefs` and `notRefSets`
both follow that one `--not`, since a second `--not` would turn the exclusion
back off. `log` with only `refSets` starts from them, not from HEAD.

## Refs, remotes and history

```ts
git.resolveRef("refs/heads/main");  // sha, or null when the ref does not resolve
git.hasHistory();                   // resolveRef("HEAD") !== null
git.headRef();                      // "main", or the literal "HEAD" when detached
git.currentBranch();                // "main", or null when detached
git.remotes();                      // ["origin", …]; [] when there are none
git.remoteGetUrl("origin");         // URL, or null — git exits 2 for an unknown remote
git.remoteGetUrls("origin");        // every URL; [] for an unknown remote
git.remoteHead("origin");           // "refs/heads/main", asked over the network
git.remoteOwnerRepo();              // { owner, repo, host, port } for origin, or null
git.remoteOwnerRepo("upstream");    // …for any remote; AsyncGit awaits the same
git.remoteAdd("origin", url);
```

`remoteOwnerRepo(remote = "origin")` is `remoteGetUrl` plus a parse: `null`
when there is no such remote or its URL names no project. The parse is
not tied to known hosts (`parseRemoteUrl`: scp-style and `scheme://[user@]host[:port]/…`),
so a self-hosted Forgejo or Gitea answers, which `parseGitUrl` would not. Two
limits: a path with groups, `group/sub/repo`, gives owner `sub` and repo
`repo`; and a port is read only from an `http(s)://` URL. The port of an
`ssh://` URL is dropped (`port: null`). It
throws outside a repository like `remoteGetUrl`; use `git.try.remoteOwnerRepo()`
to fold that into a failed outcome.

`resolveRef` passes `--verify --quiet`, so a ref that does not resolve is
`null` and an unreadable store still throws. That is why `hasHistory()` is the
way to check a repository, and `objectExists("HEAD")` is not.

`headRef` and `currentBranch` differ only on a detached HEAD: `headRef` prints
the literal `"HEAD"`, `currentBranch` answers `null`. Pick by what the caller
needs to print.

## Status and repository state

`statusReport()` answers the usual "what is going on here" in one
`git status --porcelain=v2 --branch -z`:

```ts
const report = git.statusReport();
report.branch;   // "main", or null when detached
report.head;     // HEAD's sha, or null on an unborn branch
report.upstream; // "origin/main", or null
report.ahead;    // 2, or null when there is no upstream (not 0)
report.behind;   // 0
for (const e of report.entries) {
  // e.path, e.from (a rename's source), e.staged, e.unstaged,
  // e.untracked, e.unmerged, e.x / e.y (git's letters), e.submodule
}
```

Untracked files are listed one by one (`untrackedFiles: "all"`, the
default), and `--renames` and `--ahead-behind` are always passed, so
`status.showUntrackedFiles`, `status.renames` and `status.aheadBehind` in the
user's config do not change the answer. `paths`, `ignored`, `noRenames` and
`ignoreSubmodules` narrow or widen it. Output it cannot read (a record with
too few fields, an `XY` code git does not print, a rename without its score
or source) throws the git failure rather than dropping a path;
`parseStatusV2(stdout)` answers `null` for it.

A merge or rebase under way is not in `git status`'s machine output.
`repoState()` reads the marker files git leaves in this worktree's own git
dir (`MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`,
`REVERT_HEAD`, `BISECT_LOG`) and asks whether HEAD is a branch:

```ts
git.repoState();
// { merging, rebasing, applyingMailbox, cherryPicking, reverting, bisecting, detached }
```

`gitPath(name)` and `gitPaths(names)` say where git keeps a file, as an
absolute path, the way `rev-parse --git-path` resolves it: a per-worktree
name such as `MERGE_HEAD` inside a linked worktree's own git dir, a shared
one such as `hooks` inside the common dir.

## The whole surface

Every method exists on both `Git` and `AsyncGit` with the same name and
arguments; the async one returns a promise. Each also mirrors onto
`git.try.*`, which returns a `Result<T, GitFailure>` instead of throwing.
Every method takes call options (`timeoutMs`, `env`, `maxOutputBytes`, and
`signal` on the async side) as its last argument. `revParse` is variadic, so its options are the
trailing argument that is not a string.

### Arguments that start with `-`

A ref, remote, URL, path, ref pattern or config key argument that starts with
`-` could be read by git as an option, for example `--upload-pack=...` or
`--output=<file>`. Every verb that takes such an argument refuses it: they throw a `TypeError`
before git runs. In `log` this covers `rev`, `range` and each `notRefs` entry, and in `grep` its `rev`;
a `refSets` or `notRefSets` pattern is part of its `--remotes=` token, so it needs no check.
In `diffNameOnly` and `diffStat` it covers each `rangeArgs` token, and in `checkAttr`
each attribute name, which `--stdin` leaves no `--` to fence off. The message is
`typed-git: <verb>: <param> must not start with "-" (got "...")`. `try` and
`soft` do not catch it, because it is a `TypeError`. On `AsyncGit` with
`cliBackend` it is a rejection. A backend that is not the CLI gets the request
unchecked. `revParse` is not guarded, because it passes flags on by design.
Paths after `--` are not affected. `grep` passes its pattern with `-e`, so a
pattern that starts with `-` is searched for, not refused.

To pass a path that starts with `-`, write `./-name`. For the previous branch,
write `@{-1}` instead of `-` in `checkout` and `merge`.

### A revision that is also a path

git reads `next` in `git log next` as a branch or as a path, and refuses
with `ambiguous argument 'next': both revision and filename` when both
exist, such as a branch `next` beside a folder `next/`. Every verb that hands
a revision to a command that also takes paths ends the revisions with `--`,
so the name is read as the revision: `log`, `logLines`, `logOneline`,
`logSubject`, `reflog`, `revListCount`, `diffNameOnly`, `diffStat`,
`diffNameStatus`, `diffText`, `diffTree`, `diffTreeNumstat`, `commitPaths`,
`grep` with `rev`, `aheadBehind` and `resetHard`. A path that is not
also a revision now throws rather than being read as one.

The commands that take no paths never read a revision as one, so their argv
has no `--`: `merge-base` (`mergeBase`, `isAncestor`, `mergeBaseIndependent`,
`mergeBaseOctopus`; with `--`, `--independent` lists nothing), `cherry`, `cat-file`
(`fileBytesAt` too), `rev-parse --verify` (`resolveRef`, `shortSha`),
`merge`, `rebase`, `revert` and `worktree add`.

`showAtRev` and `showAtRevChecked` pass `<rev>:<path> --`. A branch named
like a folder is no problem for `show`, but a work-tree path spelled like
the object name (a folder `HEAD:docs` holding `a.md`) is: without `--` git
stops on "both revision and filename", which `showAtRev` would read as
absent. With it, git reports a missing path as `bad revision` rather than
`path '…' does not exist in '<rev>'`. `checkout <ref> --` ends the ref too:
without it, a name that is no ref but matches a file restores that file from
the index, discarding its changes, and exits 0.

`configGet`, `configGetAll`, `configGetBool`, `configAdd` and `configUnsetAll`
also refuse a key with no section or no name: no `.`, or a leading or trailing
`.`. For a read of such a key git exits 1, the code the reads take as unset. For
`configAdd` and `configUnsetAll` it exits 2. `clone` and `fetch` refuse a
`depth` that is not a positive integer. Both checks throw a `TypeError` before
git runs.

### Queries

The paths `topLevel()`, `gitCommonDir()`, `gitDir()`, `mainCheckout()` and
`worktrees()` give are in Node's form: on Windows `C:\x`, not the `C:/x` git
prints, so they compare equal to the paths `node:path` makes.

"Absence" is the exit code this verb declares as an answer. Any other non-zero
exit throws the classified failure.

| Method | git | Absence → value |
| --- | --- | --- |
| `showAtRev(rev, path)` | `show <rev>:<path> --` | `128` → `null` |
| `showAtRevChecked(rev, path)` | `show <rev>:<path> --` | none — a missing path throws; no `soft` form |
| `revParse(...args)` | `rev-parse <args>` | `1` → `null` — needs `--verify --quiet` |
| `resolveRef(ref)` | `rev-parse --verify --quiet <ref>` | `1` → `null` |
| `hasHistory()` | `resolveRef("HEAD") !== null` | — |
| `headRef()` | `rev-parse --abbrev-ref HEAD` | none — literal `"HEAD"` when detached |
| `version()` | `--version`, once per runner | none — `{ major, minor, patch, text }`; see [Git versions](#git-versions) |
| `topLevel()` | `rev-parse --show-toplevel` | `128` → `null` (not a repository) |
| `gitCommonDir()` | `rev-parse --path-format=absolute --git-common-dir` | `128` → `null` |
| `gitDir()` | `rev-parse --absolute-git-dir` | `128` → `null` — this worktree's own dir, `<common>/worktrees/<name>` in a linked worktree |
| `mainCheckout()` | the parent of `gitCommonDir()` when that is named `.git`, bare or not (a bare `proj/.git` gives `proj`, no working tree), else `core.worktree`, this checkout when it is the main worktree, or the first `worktree list` entry | `null` outside a repository, or when that first entry is bare (a store such as `proj/.bare`) |
| `symbolicRef(ref)` | `symbolic-ref <ref>` | `128` → `null` |
| `currentBranch()` | `branch --show-current` | none — `null` when detached |
| `statusPorcelain({ paths })` | `status --porcelain --untracked-files=normal`, so `status.showUntrackedFiles=no` hides nothing | none |
| `statusEntries({ ignored })` | `status --porcelain -z --untracked-files=all [--ignored]` | none — `{ x, y, path }` rows; a rename is one row, with the source dropped; `ignored` adds each ignored file as a `!` row |
| `statusReport({ paths, untrackedFiles, ignored, noRenames, ignoreSubmodules })` | `status --porcelain=v2 --branch -z --untracked-files=<all> --renames\|--no-renames --ahead-behind [--ignored] [--ignore-submodules=<when>] [-- paths]` | none — see [Status and repository state](#status-and-repository-state); `head` is `null` on an unborn branch |
| `repoState()` | `gitPaths(markers)`, checked on disk, and `symbolic-ref HEAD` | none — `{ merging, rebasing, applyingMailbox, cherryPicking, reverting, bisecting, detached }` |
| `gitPath(name)` | `rev-parse --path-format=absolute --git-path <name>` | none — the path may not exist |
| `gitPaths(names)` | `rev-parse --path-format=absolute --git-path <name>…` | none — one path per name, in order; an empty list throws a `TypeError`, and output with more or fewer paths than names throws the git failure |
| `isDirty({ paths })` | `statusPorcelain().length > 0` | none |
| `hasStagedChanges({ allSubmodules, intentToAdd })` | `diff --no-relative --cached --quiet [--ignore-submodules=none] [--ita-visible-in-index]` | `1` → `true`, `0` → `false` — on an unborn HEAD the index is compared against the empty tree; outside a repository (`129`) it throws |
| `branches(pattern)` | `branch --list --no-column --format=%(refname)`, the `refs/heads/` rows | none |
| `branchExists(name)` | `branches(name).includes(name)` | none |
| `worktrees()` | `worktree list --porcelain -z` (git 2.36; the newline form before) | none — rows carry `locked` and `lockReason` |
| `mergeBase(a, b)` | `merge-base <a> <b>` under `LC_ALL=C` | `1` → `null` (unrelated histories); exit 1 with an `error:` or `fatal:` line throws |
| `mergeBaseIndependent(revs)` | `merge-base --independent <revs>` | none — the given revs no other given rev reaches, as full shas |
| `mergeBaseOctopus(revs)` | `merge-base --octopus <revs>` | `1` → `null` (no common ancestor) — needs two revs or more |
| `logSubject(ref)` | `log --no-show-signature -1 --format=%s <ref> --` | `128` → `null` |
| `configGet(key, { scope })` | `config [--local\|--global\|--system] --get <key>` | `1` → `null` (unset) |
| `configGetAll(key, { scope })` | `config --get-all -z <key>` | `1` → `[]` (unset) — every value, verbatim |
| `configGetBool(key, { scope })` | `config --type=bool --get <key>` | `1` → `null` (unset) — a value git cannot read as a boolean throws |
| `configGetRegexp(pattern, { scope })` | `config --get-regexp -z <pattern>` | `1` → `[]` (no match) — `{ key, value }` per value, in git's order; `value` is `null` for a key written with no `=` |
| `objectExists(rev)` | `cat-file -e <rev>` | `1`, `128` → `false` — see the caveat below |
| `lsRemote(remote, pattern, { heads, tags })` | `ls-remote` | none |
| `checkIgnore(paths)` | `check-ignore --stdin -z` | `1` → empty set (none ignored) |
| `checkIgnoreVerbose(paths)` | `check-ignore -v --stdin -z` | `1` → empty list; rows are `{ path, source, line, pattern }`, a `!` pattern is a negation; a line that is not a number throws |
| `checkAttr(attrs, paths)` | `check-attr --stdin -z <attr>...` | none — a `{ path, attr, value }` row per path and attribute; `value` is `set`, `unset`, `unspecified` or the text after `=` |
| `lsFiles({ withTree, cached, others, excludeStandard, directory, paths })` | `ls-files -z [--with-tree=<rev>]` | none — `withTree` also lists the paths in that tree, as if they were in the index |
| `lsFilesTagged()` | `ls-files -v -z` | none — `{ tag, path }` rows; `S` is skip-worktree, lowercase is assume-unchanged |
| `submodules()` | `ls-files --stage -z` | none — `{ path, commit }` per gitlink in the index, at or below the client's cwd and relative to it; whether one is checked out is on disk (its `.git`) |
| `submoduleUpdate()` | `-c protocol.file.allow=never -c protocol.ext.allow=never submodule update --init --recursive --checkout` | none; refuses `file`/`ext` URLs — checks out each submodule, nested ones too, at the commit the tree pins; clones those not yet initialised, so a `.gitmodules` URL is fetched |
| `forEachRef(pattern, { format, sort, count, contains })` | `for-each-ref` | none — lines verbatim |
| `refs(pattern)` | `forEachRef` + `parseRefRows` | none |
| `diffNameOnly({ cached, diffFilter, noRenames, renameThreshold, rangeArgs, paths })` | `diff --name-only -z [--cached] [--diff-filter=<f>] --find-renames[=<n>%]\|--no-renames [range…] [--] [paths]` | none — `--` is passed once, when there is a range token or a path; with `noRenames` a rename lists its old and new path |
| `diffNameStatus({ cached, range, noRenames, renameThreshold, ignoreSubmodules, paths })` | `diff --no-color --no-relative --name-status -z [--cached] --find-renames[=<n>%]\|--no-renames [--ignore-submodules=<when>] [range] [--] [paths]` | none — `--` is passed once, when there is a range or a path, so git never reads the range as a path |
| `diffStat({ rangeArgs, paths })` | `diff --stat [range…] [--] [paths]` | none — raw stdout |
| `diffCheck({ paths })` | `diff --check` | `1`, `2` → `{ ok: false, output }` |
| `diffText(rev?, { staged, binary, context, findRenames, paths })` | `diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short --inter-hunk-context=0 --unified=<context, default 3> [--cached] [--binary] [-M] [rev] [--] [paths]`, without `GIT_DIFF_OPTS` | none — empty string only when nothing differs; a bad rev or a non-repository throws; `--` is passed once, when there is a rev or a path, so git never reads the rev as a path; the text is plain under the [settings the flags pin](#diff-output-and-the-users-git-configuration); `binary` writes a binary file's change as a patch `git apply` replays |
| `diffNoIndex(a, b, { context, binary, findRenames, stat, numstat })` | `diff <the diffText pinned flags> (--unified=<context, default 3> \| --stat \| --numstat) [--binary] [-M] --no-index -- <a> <b>`, without `GIT_DIFF_OPTS`, `LC_ALL=C`; no repository needed | none — exit 0 is `''`, exit 1 with output is the diff; exit 1 with no output or an `error:` or `fatal:` line, or 129, throws; `-` as a path, `stat` with `numstat`, or either with `context`/`binary` throws a `TypeError` |
| `diffAddedFile(relPath, { context })` | `diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short --inter-hunk-context=0 --unified=<context, default 3> --no-index -- /dev/null <path>`, without `GIT_DIFF_OPTS` | none — exit 1 with output is success; exit 1 with no output, or any other exit but 0, throws; the text is plain, as for `diffText`; `context` is checked but changes nothing |
| `log(opts)` | `log --no-show-signature [flags] [--patch <pinned flags> --unified=<context>] [rev] [range] [--not …] [--] [paths]` | none — raw stdout, unsplit; `--` is passed once, when there is a revision or a path; `patch` adds each commit's diff with [the flags `diffText` pins](#diff-output-and-the-users-git-configuration) and no `GIT_DIFF_OPTS`, so the paths keep their `a/` and `b/` prefixes |
| `revListCount({ rev, range, refSets, notRefs, notRefSets, paths })` | `rev-list --count <revs> [--branches…] [--not …] -- [paths]` | none — a number (digits only, or it throws); needs `rev`, `range` or a `refSets` selector |
| `reflog(ref = "HEAD", { maxCount })` | `log --no-show-signature -g -z --format=%H%x1f%gD%x1f%gs [--max-count=<n>] <ref> --` | none — `{ sha, selector, message }` rows, newest first; a ref with no reflog is `[]`, an unknown ref throws |
| `logLines(opts)` | `log`, split and filtered | none |
| `logOneline(opts)` | `log --no-show-signature --format=tformat:%h %s [rev] [range] [--not …] [--] [paths]` | none — `<short sha> <subject>` lines, newest first; `log.decorate` adds no ref names; takes `log`'s revision, path and limit options |
| `commitPaths(rev)` | `diff-tree -r -z --no-commit-id --root --no-renames --ignore-submodules=none --name-only <rev> --` | none — every path the commit changed, a rename's two paths both listed; a root commit lists its files; a merge lists nothing |
| `shortSha(rev, { length })` | `rev-parse --verify --quiet --short[=<n>] <rev>` | `1` → `null` — the shortest unique prefix, at least `length` digits |
| `fileBytesAt(rev, path)` | `cat-file blob <rev>:<path>`, on the bytes runner | `128` → `null` (no such rev, path or file) — the stored bytes, no textconv or filter; the path is from the repository root |
| `upstreamOfHead()` | `branch --show-current`, then `config --get branch.<name>.remote` and `.merge` | `null` when detached or either is unset — `{ remote, merge }` |
| `worktreeIsHealthy(path)` | `rev-parse --show-toplevel` and `rev-parse --verify --quiet HEAD` at `path` | `false` when `path` is missing, is not the top of a work tree, or has no HEAD commit, or its HEAD cannot be read |
| `lsTree(rev, { recursive, long, paths })` | `ls-tree -z` | none |
| `diffTree(rev, { root, noRenames, findRenames, paths })` | `diff-tree -r --no-commit-id [--root] [--no-renames] [-M] --name-status -z <rev> -- [paths]` | none — `findRenames` adds `-M` |
| `diffTreeNumstat(rev, opts)` | `diff-tree -r --no-commit-id [--root] [--no-renames] --numstat -z <rev> -- [paths]` | none — takes the same options, and ignores `findRenames`; a count that is neither digits nor `-` throws |
| `grep(pattern, { extendedRegexp, lineNumber, noColor, rev, paths })` | `grep [-n] [-E] [--no-color] -e <pattern> [rev] [--] [paths]` | `1` → `[]` (no match) — with `rev`, the tree at that revision, each hit prefixed `<rev>:` |
| `isAncestor(a, b)` | `merge-base --is-ancestor` | `1` → `false` |
| `aheadBehind(base, tip)` | `rev-list --left-right --count <base>...<tip> --` | none |
| `cherry(upstream, head)` | `cherry <upstream> [<head>]` | none — `{ sha, equivalent }` per commit; empty output is `[]`, an unreadable line throws |
| `commitTree(tree, { parents, message })` | `commit-tree <tree> [-p <parent>]... -m <message>` | none — writes an object and no ref; needs a git identity |
| `hashObject(content, { write, type })` | `hash-object [-t <type>] [-w] --stdin` | none — the object id; `write` stores the object; `content` goes on stdin as UTF-8, unfiltered; `type: "tree"` with `""` is the empty tree |
| `hashObjectFile(path, { write, type, noFilters })` | `hash-object [-t <type>] [-w] [--no-filters] -- <path>` | none — the file's bytes, through the clean filters and line-ending conversion `git add` would apply unless `noFilters`; a missing file throws |
| `objectFormat()` | `rev-parse --show-object-format` | none — `"sha1"` or `"sha256"`; `emptyTreeId(format)`, `EMPTY_TREE_SHA1` and `EMPTY_TREE_SHA256` give the empty tree's id with no git call |
| `mktree(entries)` | `mktree -z` | none — writes a tree object and no ref; each entry is `{ mode, type?, sha, path }`, one name per entry; a duplicate name, a mode git does not write, a name git reads as `.git` (including `git~1`, `.git.` and the HFS+ spellings), or a `.gitmodules` that is not a file, each of which `git fsck --strict` reports, throws a `TypeError` |
| `readTree(rev)` | `read-tree <rev>` | none — loads the tree into the index and leaves the working tree alone; pass `env: { GIT_INDEX_FILE }` on the call to use a temporary index |
| `writeTree()` | `write-tree` | none — the tree sha of the index; writes objects and no ref; a conflicted index throws |
| `remotes()` | `remote` | none — names, not remotes |
| `remotesWithUrls()` | `remote -v` | none — `{ name, fetchUrls, pushUrls }` per remote, in git's order, with `insteadOf` and `pushInsteadOf` applied |
| `remoteGetUrl(name, { push })` | `remote get-url [--push] <name>` | `2` → `null` (unknown remote) — the first URL |
| `remoteGetUrls(name, { push })` | `remote get-url --all [--push] <name>` | `2` → `[]` (unknown remote) |
| `remoteHead(remote)` | `ls-remote --symref <remote> HEAD` | none — the full refname, or `null` when the remote names no default branch; an unreachable remote throws |
| `remoteOwnerRepo(remote = "origin")` | `remote get-url <remote>`, parsed | `2` or an unparseable URL → `null` |

`objectExists` declares both `1` and `128` absent, so `false` cannot tell an
empty repository from a dangling HEAD or a missing object store. Use
`hasHistory()` to ask whether a repository has history.

### Mutations

Every mutation except `configRemoveSection` and `configUnsetAll` declares no
absence: a non-zero exit throws the classified failure, because the only sane
handling of "the write did not happen" is to surface it. `configRemoveSection`
declares 128 absent and returns `false` when there is no such section.
`configUnsetAll` declares 5 absent and returns `false` when the key was not
set. `push`, listed under Integration, declares exit 1 absent and returns the
rejected refs.

| Method | git |
| --- | --- |
| `fetch(remote, refspec, { prune, refmap, quiet, noWriteFetchHead, depth, noTags })` | `fetch` — `prune: true` is `--prune`, `prune: false` is `--no-prune` (beats `fetch.prune` and `remote.<name>.prune`), no `prune` passes neither; `refmap` is `--refmap=<refspec>`, and `refmap: ''` writes only the refspecs given |
| `fetchMany(remotes, { prune, quiet, noWriteFetchHead, noTags, jobs })` | `fetch --multiple [--jobs=<n>]` — every remote in one call, `jobs` at once; `prune` as for `fetch`; no `refmap`, which git ignores with `--multiple`; an empty list or a `jobs` that is not a positive integer throws a `TypeError` |
| `add(paths, { all, update, intentToAdd })` | `add` (paths go after `--`) |
| `rmCached(paths, { recursive, ignoreUnmatch, quiet })` | `rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>` — untracks and keeps the files; a path that matches nothing throws unless `ignoreUnmatch`; an empty `paths` throws a `TypeError` |
| `checkoutIndex(paths, { all, prefix, force })` | `checkout-index [-f] [--prefix=<p>] (-a \| -- <paths>)` — paths or `all`, exactly one; without `force`, git refuses a file already there that differs from the index |
| `commit({ message, body } \| { messageFile } \| { messageStdin }, plus { allowEmpty, amend, noVerify, signoff, author, paths } in the same object)` | `commit` — one argument, e.g. `commit({ message, allowEmpty: true })`; one message source, enforced by the types; `messageStdin` is `-F -` with the string on stdin, no temp file. `paths` appends `-- <paths…>`: only those paths are committed, from the working tree, and anything else staged stays staged. An empty `paths` throws a `TypeError`, because git would commit everything staged |
| `configSet(key, value, { scope })` | `config` |
| `configRemoveSection(name)` | `config --remove-section` — `false` when there is no such section |
| `configAdd(key, value, { scope })` | `config --add` — one more value; the key's others stay |
| `configUnsetAll(key, { scope })` | `config --unset-all` — `false` when the key was not set (exit 5) |
| `init(path, { bare, initialBranch, quiet })` | `init` |
| `clone(url, dest, { depth, branch, bare, mirror, singleBranch, noTags, noCheckout, quiet })` | `clone` — `noCheckout` is `--no-checkout`; a relative `dest` resolves in the client's working directory; `branch` takes a branch or a tag, not a sha; with `mirror`, `noTags` has no effect and `singleBranch` holds for the clone only |
| `resetHard(rev)` | `reset --hard <rev> --` |
| `resetMerge(rev)` | `reset --merge <rev> --` — as `merge --abort` resets: unmerged entries go back too, and unstaged changes to files the reset need not touch stay |
| `clean({ directories, nested })` | `clean -f`, `-fd`, `-ffd` with `nested` (also nested repositories) — ignored files are kept |
| `deleteBranch(name, { force })` | `branch -d` / `-D` |
| `deleteRef(ref, { expected })` | `update-ref -d <ref> <expected>` — refuses when `ref` has moved |
| `updateRef(ref, sha, { oldSha, reason })` | `update-ref [-m <reason>] <ref> <sha> <oldSha>` — refuses when `ref` is not at `oldSha`; `oldSha: null` refuses when `ref` exists. `ref` is `HEAD` or a full `refs/…` name, and `oldSha` a full sha; anything else throws a `TypeError` |
| `worktreeAdd(path, { branch, resetBranch, startPoint, detach, hooksPath })` | `worktree add` — `branch` is `-b`; `resetBranch` picks `-B` (create, or reset an existing branch), as for `checkout`; `hooksPath` sets `core.hooksPath` for this one command |
| `worktreeRemove(path, { force })` | `worktree remove` |
| `worktreeMove(from, to, { force })` | `worktree move` — `force` takes a `to` still registered to a worktree whose folder is gone; a locked worktree does not move even with it |
| `worktreeUnlock(path)` | `worktree unlock` |
| `worktreeLock(path, { reason })` | `worktree lock [--reason=<text>]` — a worktree already locked throws |
| `worktreePrune({ dryRun, expire, strict })` | `worktree prune --verbose [--dry-run] [--expire=<time>]`, with `LC_ALL=C` — `{ name, reason }` per record removed, or that would be with `dryRun`; git's lines are read from stdout (git 2.34) and stderr (2.35 and later); other lines are skipped, or with `strict: true` any non-blank line on either stream that is not a `Removing worktrees/` line throws the classified failure, with the first such line in its `unreadable` |
| `pull(remote?, refspec?, { ffOnly, noFf, rebase, autostash, quiet })` | `pull --no-edit` — `rebase: true` is `--rebase`, `false` is `--no-rebase`, omitted leaves it to `pull.rebase`; a conflict or a refused fast-forward throws |
| `remoteAdd(name, url)` | `remote add` |
| `remoteSetHead(remote, { branch } \| { auto: true } \| { delete: true })` | `remote set-head <remote> <branch>\|--auto\|--delete` — exactly one, enforced by the types and at run time |
| `remoteSetBranches(remote, branches, { add })` | `remote set-branches [--add]` — an empty `branches` throws a `TypeError`, because git would clear every fetch refspec |
| `gc({ auto, aggressive, prune, quiet })` | `gc` — `prune` is a date such as `'now'` for `--prune=<date>`, or `false` for `--no-prune` |
| `maintenanceRun({ tasks, auto, quiet })` | `maintenance run [--auto] [--quiet] [--task=<task>…]` — an unknown task throws |
| `submoduleSync({ recursive, quiet, paths })` | `submodule sync` — copies each URL from `.gitmodules` into the config |
| `checkout(ref, { branch, resetBranch, force, noTrack })` | `checkout … <ref> --` — `resetBranch` picks `-B`; `noTrack` adds `--no-track`, so the new branch gets no `branch.<name>.remote` or `.merge` |
| `checkoutSide(side, paths)` | `checkout --ours\|--theirs --` |
| `mergeAbort()` / `rebaseAbort()` | `merge --abort` / `rebase --abort` |
| `revert(rev, { noCommit, mainline })` | `revert --no-edit [--no-commit] [-m <n>] <rev>` — a conflict throws and leaves the revert in progress |
| `revertAbort()` / `revertQuit()` | `revert --abort` / `revert --quit` (keeps the index and the tree) |
| `restore(paths, { source, staged, worktree })` | `restore [--source=<rev>] [--staged] [--worktree] -- <paths>` — an empty `paths` throws a `TypeError` |

### Integration

Exit 1 is declared absence: a conflict or a rejected ref is an answer. Every
other non-zero exit throws.

| Method | git | Returns |
| --- | --- | --- |
| `merge(ref, { noFf, noCommit, ffOnly, message })` | `merge --no-edit` | `MergeOutcome` — with `ffOnly`, a merge that cannot fast-forward throws |
| `rebase(onto, { autostash, upstream, forkPoint })` | `rebase` (`--onto <onto> <upstream>` with `upstream`; `--fork-point` with `forkPoint`) | `RebaseOutcome` |
| `rebaseContinue()` | `-c core.editor=true rebase --continue` | `RebaseOutcome` |
| `mergeTree(ours, theirs, { mergeBase })` | `merge-tree --write-tree --name-only -z` | `MergeTreeOutcome` |
| `lsFilesUnmerged()` | `ls-files -u -z` | `UnmergedEntry[]` — mode, sha, stage, path |
| `push(remote, refspec \| refspecs, { atomic, delete, forceWithLease })` | `push --porcelain` | `PushReport` — `{ refs, stderr }`, one `PushRefResult` per ref; a `'!'` ref also has `rejection` and `detail`, explained in `PUSH_REJECTIONS`; exit 1 without a rejected ref throws. `forceWithLease` takes `true`, a pinned `{ ref, expect }` (`expect: null` = ref must be absent) or one per ref; `forceWithLeaseArg(lease)` is the pure formatter. `true` is the bare form: it overwrites whatever is on the remote, so prefer the pinned form. `delete` is `--delete`, and a pinned lease deletes only while the remote ref holds `expect` |

### Composed operations

Each runs a few of the verbs above. They come from the Rust crate's
`commit`, `clone` and `worktree` modules.

| Method | Runs | Returns |
| --- | --- | --- |
| `commitOnly(paths, message, { author })` | `commit [--author=<a>] -m <message> -- <paths>` with `GIT_LITERAL_PATHSPECS=1`, then `rev-parse --verify --quiet HEAD` | the new sha — other staged work stays staged; a HEAD with no commit after it throws the git failure; an empty `paths` throws a `TypeError` |
| `revertOnly(rev, message, { author })` | `commitPaths`, `rev-parse --git-path` for an operation under way, `diff --no-relative --cached --quiet --ignore-submodules=none --ita-visible-in-index`, `revert --no-edit --no-commit`, then `commit --allow-empty` of the whole index and `rev-parse --verify --quiet HEAD` | the new sha, or `null` when `rev` changes no file or its revert changes nothing (after `revert --quit`). It refuses with an `exit` failure, changing nothing, when anything at all is staged (an intent-to-add entry or a submodule commit included) or a merge, cherry-pick, revert, rebase or `git am` is under way or a multi-commit sequence has stopped. A path the revert follows through a later rename is committed too. A revert git refuses (exit 128, such as unstaged changes to a file it would touch) is left alone; after a conflict or a failed commit it rolls back with `reset --merge HEAD` and `revert --quit`, keeping unstaged changes to other files, and throws. When that reset fails, `revert --quit` is not run and the reset's own failure is thrown, with its real exit code (128) and a message that names the step that failed and the reset: restore the files it names (`git restore <path>`), then run `git revert --abort`; `git stash` would clear the revert |
| `pushUpstream(pushOptions)` | `upstreamOfHead`, then `push <remote> HEAD:<merge>` with `GIT_TERMINAL_PROMPT=0` | the `PushReport`, or `null` without an upstream |
| `cloneAtRef(url, dest, ref?)` | `clone --quiet --depth 1 --branch <ref>`; when git refuses (a sha), `clone --quiet` and `checkout <ref> --` | nothing — a transport failure is not retried; a `ref` that starts with `-` throws a `TypeError` before anything is cloned |
| `refreshToRef(ref = "HEAD")` | `fetch --quiet --depth 1 origin <ref>` (a full fetch when git refuses), then `checkout --force FETCH_HEAD --` | nothing — local changes are discarded, HEAD is detached |
| `cachedCheckout(url, dest, ref?)` | `cloneAtRef` when `dest` has no `.git`, else `refreshToRef` there | `{ sha, cloned }`; a sha as `ref` must be a full one, or the second call throws; a checkout with no HEAD commit throws the git failure |
| `worktreeCreate(base, branch, id, { hooksPath })` | `worktree add -b <branch> <base>/<id>`, or `worktree add <base>/<id> <branch>` when the branch exists | the path; a relative `base` is from the cwd and is created; an existing path is returned unchecked |
| `worktreeDiscard(path)` | `worktree remove --force <path>` | nothing — no git runs when `path` is gone; the branch is kept |

`gitInstall({ env })`, a plain function, finds the `git` the default runner
would spawn (an absolute `PATH` entry, through command-seam's `which`) and
runs its `git --version`: `{ path, version }`, or `null` when there is no git
to run.

### Escape hatches and re-rooting

| Method | What |
| --- | --- |
| `raw(argv, opts)` | Run anything. Returns `CommandResult`; you read `exitCode`. |
| `rawChecked(argv, opts)` | Same, but throws the classified failure on a non-zero exit or on output cut short at a cap or a timeout. |
| `rawBytes(argv, opts)` | `raw` with stdout as a `Buffer`: the bytes git wrote, never decoded. Experimental. |
| `rawBytesChecked(argv, opts)` | `rawChecked` with stdout as a `Buffer`. Experimental. |
| `at(cwd)` | The same client rooted elsewhere, reusing the runner or backend. |
| `try.*` | The whole surface again, returning `Result<T, GitFailure>` (from `@osdlc/result`) instead of throwing. |
| `soft.*` | Every verb with an absence value, returning it instead of throwing. |

Use `raw` for a one-off command, such as `tag -a`, `update-ref --stdin` for
several refs in one transaction, or a patch from `diff --unified`. A git
command gets its own verb only when it has a parser worth sharing or an
absence worth declaring.

### Byte-exact output

Every verb, `raw` and `rawChecked` decode stdout as UTF-8. Bytes that are not
valid UTF-8 become U+FFFD, so a blob, a file name or a patch line in another
encoding changes on the way. `rawBytes` and `rawBytesChecked` return stdout
as the bytes git wrote. Stderr stays text, and a failure reads as it does for
`rawChecked`.

```ts
const blob = git.rawBytesChecked(["cat-file", "blob", "HEAD:logo.png"]).stdout;
createHash("sha256").update(blob).digest("hex"); // the hash of the blob itself

git.rawBytesChecked(["status", "--porcelain", "-z", "--ignored"]).stdout; // names as stored
git.rawBytesChecked(["diff", "--cached", "--binary"]).stdout;            // a patch, byte for byte
```

They run on a second runner, `bytesRunner` (a `BytesCommandRunner` on `Git`,
an `AsyncBytesCommandRunner` on `cliBackend`). Without a `runner` it defaults
to command-seam's bytes runner, with the same absolute-`PATH` rule. A client
given a `runner` and no `bytesRunner` throws `UnsupportedRequest` from both,
so a fake or a supervised runner is never bypassed by a default spawn:

```ts
new Git(cwd, { runner: fake, bytesRunner: fakeBytes });
new AsyncGit(cwd, { backend: cliBackend({ runner, bytesRunner }) });
```

They are experimental because command-seam's bytes runners are. `input` is
still a string, so bytes cannot be piped in yet (see [Limits](#limits)).

Two verb options cover the common byte-sensitive cases without dropping to
`rawBytes`. `statusEntries({ ignored: true })` adds each ignored file as a
`{ x: "!", y: "!" }` row. `diffText(rev, { binary: true })` writes a binary
file's change as a `GIT binary patch`, which is ASCII, so the string holds it
intact and `rawChecked(["apply"], { input: patch })` replays it. A text file
whose lines are not UTF-8 still loses bytes in `diffText`. Read that patch
with `rawBytesChecked`.

### Many objects at once

`catFileBatch(names, { maxBytes, chunkBytes })` reads many objects, byte for
byte, in a few processes rather than one `git show` each. `names` are anything
`git cat-file` reads, such as `rev:path` or a sha. It runs
`cat-file --batch-check` for the sizes, then `cat-file --batch` for the blobs
within `maxBytes`, in groups of about `chunkBytes` (64 MiB). It returns a map
from each name to one of:

| `kind` | Fields | Meaning |
| --- | --- | --- |
| `text`, `binary` | `sha`, `size`, `bytes` | a blob; `binary` has a NUL in its first 8000 bytes |
| `too-large` | `sha`, `size` | a blob over `maxBytes`; not read |
| `not-blob` | `type`, `sha`, `size` | a tree, commit or tag, such as `rev:dir`; not read |
| `missing` | | no such object, or a short sha that names more than one; also a `rev:path` that is a submodule, unless its commit is in this repository |

```ts
const got = git.catFileBatch(changed.map((p) => `HEAD:${p}`), { maxBytes: 1 << 20 });
for (const [name, e] of got) if (e.kind === "text") scan(name, e.bytes.toString("utf8"));
```

`catFileBatchChunks` yields the map one group at a time, so a caller can use
the bytes and drop them before the next read; `AsyncGit` has both, with
`for await` on the chunks. A name that is empty or holds a newline, a NUL or a trailing CR
throws `TypeError` (the protocol is one name per line). The entry `bytes` are
views of the group's buffer. Both run on the `bytesRunner`, so they are
experimental and throw `UnsupportedRequest` where `rawBytes` does.

## Driving the CLI, or something else

`AsyncGit` calls a `GitBackend`, which takes a `GitRequest` (a plain,
serializable description of one operation) and returns its typed result. The
request is not argv on purpose. argv is a CLI detail, and a backend built on
a pure-JavaScript git has no argv to receive.

```ts
import { AsyncGit, cliBackend, partialBackend } from "@osdlc/typed-git";

// The default: every request becomes a `git` subprocess.
new AsyncGit(cwd, { backend: cliBackend() });

// Anything else: implement what you can, and say so about the rest.
const backend = partialBackend("in-memory", {
  currentBranch: async () => "main",
  branches: async () => ["main", "topic"],
});
await new AsyncGit(cwd, { backend }).branchExists("topic"); // true
await new AsyncGit(cwd, { backend }).worktrees();           // UnsupportedRequest
```

Because a request is data, it can also be logged, queued, or replayed. The
exceptions are `raw` and `rawBytes`, which are argv by definition.

A backend that does run argv can say what it would run. The optional,
experimental `argvFor(argv, opts)` answers `argv` with the backend's binding
and `-c` settings in front. `AsyncGit` uses it to name the command in a
failure it raises itself, such as a `revertOnly` refusal, as `Git` does.
`cliBackend` implements it. Without it, the failure names the bare argv.

## Injecting the subprocess seam

`Git` takes a `CommandRunner` and `cliBackend` takes an `AsyncCommandRunner`,
both from [`@osdlc/command-seam`](https://www.npmjs.com/package/@osdlc/command-seam).
Replace the runner when you want a real `git` but your own way of spawning
it, such as a fake in tests, a supervised child, or your own timeout policy.

```ts
import { Git, type CommandRunner } from "@osdlc/typed-git";

const calls: string[][] = [];
const recording: CommandRunner = {
  run(argv) {
    calls.push(argv);
    return { exitCode: 0, stdout: "main\n", stderr: "" };
  },
};

const git = new Git("/nowhere", { runner: recording });
git.currentBranch(); // "main"
calls;               // [["branch", "--show-current"]]

// An exit code the verb does not declare as absence throws.
const failing: CommandRunner = {
  run: () => ({ exitCode: 128, stdout: "", stderr: "fatal: not a git repository\n" }),
};
new Git("/nowhere", { runner: failing }).currentBranch(); // throws FailureError (kind "not-a-repo")
```

The default runner finds `git` on absolute `PATH` entries only, so a file named
`git` in the checkout cannot run in its place. A real runner you build yourself
should do the same: `spawnRunner("git", { absolutePathOnly: true })`.

A fake runner behind a version-gated verb (`worktrees`, `mergeTree`; see
[Git versions](#git-versions)) would also be asked for `git --version`. Pin
the version so it is not:

```ts
const git = new Git("/nowhere", { runner: recording, gitVersion: "2.55.0" });
git.worktrees(); // runs `worktree list --porcelain -z`, and no `--version`
```

A fake without the pin must answer `["--version"]` (once per runner) with
`git version <x.y.z>`, or the gated verb fails as `exit`.

`runner: undefined` is the same as omitting it, so a caller holding an optional
runner passes it straight through, without a conditional spread. `cliBackend`
accepts it too. The same holds for `bytesRunner`, the runner behind
`rawBytes` (see [Byte-exact output](#byte-exact-output)). A fake `runner`
needs a fake `bytesRunner` beside it before `rawBytes` can run.

A git hook exports `GIT_DIR`, so a program it starts runs every git against
the hook's repository, whatever directory it runs in. `withoutRepositoryVars(runner?)`
wraps a runner so its children do not inherit `GIT_DIR`, `GIT_WORK_TREE`,
`GIT_COMMON_DIR`, `GIT_INDEX_FILE`, the object-store variables or
`GIT_CEILING_DIRECTORIES` (the list is `REPOSITORY_VARS`), and git finds the
repository from the directory it runs in. A value a call sets itself still
wins. It wraps any runner, so a program that runs git for you, such as `gh`,
can go through it too.

```ts
const git = new Git(checkout, { runner: withoutRepositoryVars() });
```

`gitConfigEnv(entries, parent?)` gives the variables that set each
`[key, value]` in `entries` for every git they reach, to pass as a call's
`env`. It sets each one after whatever `parent` (default `process.env`)
holds, both as the next `GIT_CONFIG_KEY_<n>` pair and at the end of
`GIT_CONFIG_PARAMETERS`. git reads `GIT_CONFIG_PARAMETERS` last, so a `-c`
that a parent git passed on, as to a program a git alias or hook started,
does not win over it. `hooksOffEnv(parent?)` is `gitConfigEnv` with
`core.hooksPath=/dev/null`: no hook runs, not even one a relative
`-c core.hooksPath=.husky` points at in the checked-out files.

```ts
new Git(checkout, { runner: withoutRepositoryVars() }).checkout(sha, { env: hooksOffEnv() });
new Git(clone).fetch('origin', undefined, { env: gitConfigEnv([['gc.auto', '0']]) });
```

The runner and result types, `CommandFailed`, `spawnRunner`, `spawnRunnerAsync`,
`spawnRunnerBytes`, `spawnRunnerBytesAsync`, `runChecked`, `runCheckedAsync`
and `asAsync` are re-exported from command-seam, so wiring a runner or catching
a `CommandFailed` needs one import rather than two. Import other runners, such
as `streamRunner`, from `@osdlc/command-seam`.

## Settings for every call: `env`, `config`, timeouts

A client can carry what every call it makes should run with. `Git` takes the
options on the client; `AsyncGit` takes them on `cliBackend`. A call can pass
each of them again, and the call's value wins.

```ts
const git = new Git(checkout, {
  // Set a variable, or remove an inherited one with `undefined`.
  env: { GIT_TERMINAL_PROMPT: "0", GIT_DIR: undefined },
  // `-c <key>=<value>` before every command, after `--git-dir`.
  config: [["core.quotePath", "false"], ["gc.auto", "0"]],
  // The default time limit for every call.
  timeoutMs: 30_000,
});

git.statusReport({ config: [["status.relativePaths", "false"]], timeoutMs: 5000 });

const asyncGit = new AsyncGit(checkout, {
  backend: cliBackend({ env: { GIT_DIR: undefined }, timeoutMs: 30_000, processGroup: true }),
});
```

- `env` entries are merged over the parent environment: the client's first,
  then the call's, then the few a verb sets itself (the C locale). An
  `undefined` value removes the variable from git's environment, so a client
  started from a hook can drop the hook's `GIT_DIR`.
- `config` entries become `-c <key>=<value>` options, the client's before the
  call's. git reads a `-c` after every config file, so they win over the
  repository's config, and a later entry wins over an earlier one. A key
  that is empty, has no `.`, starts with `-` or holds `=` or a newline
  throws a `TypeError` where it is given, before git runs. `raw` and
  `rawChecked` get them too.
- `timeoutMs` on the client is the default for every call; a call's own
  `timeoutMs` replaces it.
- `processGroup` and `killTree` (on `cliBackend` and on any `AsyncGit` call)
  run git as its own process group, so a timeout or an abort also kills what
  git started: a hook, a credential helper, `ssh`. They are command-seam's
  options of the same names. The sync client cannot do this: its runner
  kills only git itself.

A git that ends on a signal, from a timeout or from outside, fails with kind
`signal` (or `timeout` or `aborted`), and the failure's `signal` field names
the signal (`"SIGTERM"`).

## Also: git references

`parseGitUrl` turns any git reference (https, ssh, scp-style, `owner/repo`
shorthand, `github:owner/repo`) into its host, user, and project, using
`hosted-git-info`. `gitSshUrl` builds the scp-style clone URL from it. Both
return `null` for anything that is not a known git host. They only parse and
never run git, so nothing here throws.

```ts
parseGitUrl("github:acme/widgets#v1");
// { type: "github", domain: "github.com", user: "acme",
//   project: "widgets", committish: "v1" }
parseGitUrl("https://example.invalid/acme/widgets"); // null — not a known host
gitSshUrl("acme/widgets");                           // "git@github.com:acme/widgets.git"
```

`parseRemoteUrl` is the host-agnostic counterpart for a clone URL read out of
a checkout's own config: any host, with its `port`, no `hosted-git-info`. It
is what `remoteOwnerRepo` uses, and it stays on `@osdlc/typed-git/client`.
Use it for a remote read from a checkout (any host); use `parseGitUrl` /
`parseRepoRef` for a URL a person pasted.

`parseRemoteRepo` reads a remote into `{ host, owner, repo }`, for a known
host and any other alike. It tries `parseGitUrl` first, so shorthand reads as
GitHub and a GitLab nested group stays whole in `owner`, then falls back to
`parseRemoteUrl`, so a GitHub Enterprise or self-hosted Forgejo remote
answers too. `host` is lower-cased and carries no port, and GitHub's other
names for itself (`ssh.github.com`, its SSH over port 443, and
`www.github.com`) read as `github.com`. In a `scheme://` URL the host starts
after the last `@` before the path, so an unescaped `@` in a password puts no
part of it in `host`. An unescaped `/` ends the user part, as in any URL.
Decide which forge a remote is on from `host`, not from the URL text.

```ts
parseRemoteRepo("git@github.com:acme/widgets.git");
// { host: "github.com", owner: "acme", repo: "widgets" }
parseRemoteRepo("https://forge.example.com:3000/team/app.git");
// { host: "forge.example.com", owner: "team", repo: "app" }
parseRemoteRepo("ssh://git@ssh.github.com:443/acme/widgets.git");
// { host: "github.com", owner: "acme", repo: "widgets" }
parseRemoteRepo("/srv/git/repo.git"); // null — a local path names no project
```

`readRemote` reads a remote as `parseRemoteRepo` does, but resolves an SSH
config alias first. A remote such as `git@github-work:acme/widgets.git`
names a `Host` entry in `~/.ssh/config`, the usual setup for two accounts on
one forge, so its host is not the forge's. `readRemote` asks `ssh -G` for the
host behind it, as `gh` does, and reads the URL again with that host in
place of the alias. So the answer is what `parseRemoteRepo` gives for the
real host: lower-cased, `ssh.github.com` as `github.com`, a known host's
`www.` dropped, and a GitLab nested group whole in `owner`. It asks only for an SSH
remote (`ssh://`, `git+ssh://`, `ssh+git://` or scp-like; `isSshRemote`
says which) whose host is not `github.com`, and it asks for the alias as the URL
writes it, since ssh matches `Host` patterns by letter case. An alias ssh cannot
resolve keeps its own name.

The second argument is the resolver. `sshAliasResolver(runner?)` builds one
that runs `ssh -G -- <alias>` from the home directory with a 5 s limit, and
caches each answer for its own life. It passes ssh only a plain host name:
labels of letters, digits, `_` and `-`, joined by `.`, so `github_work`
resolves. Any other alias, such as one holding `$(…)`, `;`, `%` or a space,
keeps its own name with no ssh call.
`ssh -G` reads your SSH config, and an OpenSSH before 9.6 puts the host into
a `Match exec` command unchecked, while a checkout's own config chooses its
remote's host. `runner` defaults to command-seam's
`spawnRunner("ssh")`, found on absolute `PATH` entries only; pass a fake to
test without ssh. Without a resolver, `readRemote` uses one built that way,
shared by the process.

`sameRepo(a, b)` says whether two coordinates name one repository: owner and
repo in any letter case, and the host too when both carry one. A
`RepoCoordinate` is `{ owner, repo, host? }`, so a `RemoteRepo` is one.

```ts
const resolve = sshAliasResolver(); // or sshAliasResolver(fakeRunner)
readRemote("git@github-work:acme/widgets.git", resolve);
// { host: "github.com", owner: "acme", repo: "widgets" }
//   when ~/.ssh/config maps github-work to ssh.github.com
sameRepo({ owner: "Acme", repo: "Widgets" }, { host: "github.com", owner: "acme", repo: "widgets" });
// true — no host on the left, so the host is not compared
```

`parseRepoRef` answers the question a clone command asks. Given anything a
person might paste (a clone URL, the page of a pull request or a file, a bare
`owner/repo`), which repository is it, and what does `git clone` take? It returns
the host, owner and repo, a clone URL, and any branch the input named. An
explicit `https://…` or `git@…:` input keeps its protocol; shorthand takes
the `protocol` argument (default `https`).

```ts
parseRepoRef("https://github.com/acme/widgets/pull/12");
// { host: "github.com", owner: "acme", repo: "widgets",
//   cloneUrl: "https://github.com/acme/widgets.git", committish: null }
parseRepoRef("acme/widgets", "ssh")?.cloneUrl;
// "git@github.com:acme/widgets.git"
parseRepoRef("./a/local/path"); // null — the input names no repository
```

## Subpath exports

`@osdlc/typed-git/client` is everything above except the URL parsers
(`parseGitUrl`, `gitSshUrl`, `parseRemoteRepo`, `parseRepoRef` and their types),
the remote matching built on them (`readRemote`, `sshAliasResolver`,
`isSshRemote`, `sameRepo` and their types) and the checkout
walks (`checkoutRoot`, `discoverCheckouts`, `scanForCheckouts`, their types,
`DEFAULT_MAX_DEPTH` and `DEFAULT_WARN_AFTER`). It has no `hosted-git-info` on
your module graph. That package stays in `dependencies` either way, so this
makes the bundle smaller, not the install.

`@osdlc/typed-git/testing` builds throwaway repositories:

- `makeGitFixture({ dir?, parent?, prefix?, identity?, initialBranch?, bare? })`
  — one initialized repo.
- `makeOriginAndCheckout({ parent?, identity?, initialBranch?, files? })` — an
  origin plus a clone of it. Returns `{ origin, checkout, cleanup }`.
- `makeBareAndWorker({ remoteName?, parent?, identity?, initialBranch? })` — a
  bare store plus a separately initialized worker that names it as a remote.
  Returns `{ bare, worker, remoteName, parent, cleanup }`. It is not a clone:
  the worker starts with no history and no tracking, so its first push is a
  real first push into an empty store.

`cleanup()` is manual. Nothing removes a fixture when the process exits, so
call it in a `finally` block or an `afterEach`. The helpers have named option
and result types: `MakeOriginAndCheckoutOptions`, `OriginAndCheckout`,
`MakeBareAndWorkerOptions` and `BareAndWorker`.

All of them pin an identity and the commit dates through the environment, so a
suite that asserts on a sha gets the same sha every run. Only the identity
is isolated, with `commit.gpgsign=false` and `core.autocrlf=false` in each
fixture repository: a file git checks out reads back as committed, on Windows
too. `core.hooksPath`, `commit.template`, `init.templateDir` and other global
or system git config still apply, and so does `core.autocrlf` in a clone a
suite makes itself. To isolate them, set `GIT_CONFIG_GLOBAL` and
`GIT_CONFIG_NOSYSTEM` through `identity`. The identity is set
as the fixture client's client-level `env`, so every call through
`fixture.git` carries it, the suite's own calls included, not just the ones
the fixture makes. `IDENTITY` is exported and frozen, so a suite asserting on
dates reads the pinned values instead of re-declaring them. `fixture.commit(msg,
files, { date, env })` overrides them for one commit.

Pass `parent` to put two related repos under one directory (and `dir` to name
one exactly). Use it to have a suite delete a single tree at the end, or to
assert on relative paths between two repositories. `cleanup()` removes the
`dir` you named. The one from `makeBareAndWorker` removes its whole `parent`,
including a `parent` you passed in. `makeOriginAndCheckout` removes only its
two repositories. Do not point either at anything you want to keep.

```ts
import { makeGitFixture } from "@osdlc/typed-git/testing";

const fx = makeGitFixture();
try {
  const head = fx.commit("first", { "a.md": "one\n" });
  fx.git.resolveRef("HEAD") === head; // true
} finally {
  fx.cleanup();
}
```

## Also: finding a checkout without git

`checkoutRoot(path)` finds the git checkout containing `path` by walking up
for a `.git` entry. It reads the filesystem only and runs no git process.
`path` may be a file or a directory. It returns `null` rather than throwing
when there is no checkout. It does not tell a linked worktree (`.git` as a
file) from a main checkout (`.git` as a directory). Callers that need git's
own answer (bare repos, `GIT_DIR` overrides) use `Git#topLevel()` instead.

```ts
import { checkoutRoot } from "@osdlc/typed-git";

checkoutRoot("/repo/src/deep/file.ts"); // "/repo"
checkoutRoot("/tmp/not-a-repo");        // null
```

`discoverCheckouts(dir, { maxDepth, warnAfter, onWarn })` walks the other way.
It returns the sorted checkouts below `dir`. The walk stops at each checkout
and does not enter directories whose names start with a dot. One that is itself
a checkout, such as a clone of an owner's `.github` repository, is returned.

- `maxDepth` counts levels below `dir`; the default is 3.
- `warnAfter` is the number of directories read before one warning; the
  default is 10,000. `Infinity` turns the warning off.
- `onWarn` receives the warning message. It defaults to a line on stderr.
  Pass `() => {}` to silence it.

`scanForCheckouts` takes the same arguments and returns
`{ checkouts, directoriesScanned, depthLimited }`. A non-zero `depthLimited`
means `maxDepth` stopped the walk, so a repository may be missing.

A linked worktree has a `.git` entry too, so it counts as a checkout. To get
one row per repository, map each result through `mainCheckout()` and
de-duplicate.

`resolveGitDirs(dir, { fs, invalid })` reads a checkout's git directory and
common directory from files, with no git process: `<dir>/.git`, the
`gitdir:` line of a `.git` file (relative to the file's folder), and the git
directory's `commondir` and `gitdir` files. It answers `null` when `dir` has
no `.git`, and does not walk up; pass it `checkoutRoot(path)`.

```ts
import { resolveGitDirs } from "@osdlc/typed-git";

const dirs = resolveGitDirs("/work/feature")!; // a linked worktree of /repo
dirs.gitDir;          // "/repo/.git/worktrees/feature": its HEAD and index
dirs.commonDir;       // "/repo/.git": objects, refs, config, info/exclude
dirs.linked;          // true
dirs.backLinkMatches; // true: the record names this .git back
dirs.mainCheckout;    // "/repo"
```

A `.git` file that does not start with `gitdir: <path>` throws, or gives
`null` with `invalid: "null"`. As in git, only the line endings at its end are
dropped: a `gitdir:` line after other text names nothing. A worktree whose
record was pruned still gets a common directory, inferred from the record's
path (`commonDirSource: "inferred"`). `fs` takes the four reads it makes
(`readText`, `isDirectory`, `exists`, `realpath`) for a caller with its own
file access; the default, `nodeGitDirsFs`, reports a missing path as `null`
(or `false`) and throws any other error, `realpath`'s included: a back-link
that is a symbolic-link loop throws rather than reading as one that names
another tree.

When git can run, `Git#gitDir()` and `Git#gitCommonDir()` give git's own
answer, `GIT_DIR` and `core.worktree` included.
[Finding git directories without git](docs/guide/git-dirs-without-git.md)
shows how the answer covers the usual hand-written readers.

## Limits

- No call has a default timeout unless the client sets one (`timeoutMs` on
  `Git` or `cliBackend`). Pass `timeoutMs` where a hung `git` would hurt.
- `Git` kills a child that writes more than 256 MB to one stream and throws
  the classified failure. `AsyncGit` has no such cap. The `maxOutputBytes` call
  option sets the cap for one call on either client. Output cut short at a
  cap or a timeout is a failure, never an answer.
- Verbs return text. Only `rawBytes` and `rawBytesChecked` return stdout as
  bytes. `input` is a string on every call, `rawBytes` and `hashObject` too,
  because command-seam takes stdin as a string. For binary stdin, such as
  `hash-object --stdin` on a binary file or `apply` of a patch read with
  `rawBytes`, write the bytes to a file and pass its path
  (`hash-object <file>`, `apply <file>`). See
  [D-04](docs/planning/decisions/D-04-byte-output.md).
- Output is captured, never streamed. For live progress from `clone` or
  `fetch`, run git through command-seam's `streamRunner`.
- `Git` cannot cancel a call, and on a timeout it kills git but not what git
  started. `AsyncGit` takes a `signal`, and `processGroup` or `killTree`
  kill git's children too.
- A thrown `FailureError` carries the `GitFailure` in `error.failure`, with
  `argv`, `exitCode` and `detail`. Read `detail` for git's message, because
  git writes some failure text to stdout. `error.cause` is the
  `CommandFailed`, with the raw `result`.
- `UnsupportedRequest` is not a git failure, so `try` and `soft` let it
  through.
- `merge`, `rebase`, `rebaseContinue`, `push`, `mergeBase`, `diffNoIndex`,
  `worktreePrune` and `version` run with `LC_ALL=C`. Any other verb that reads
  git's messages assumes English output, so a localized git can change what it
  returns.
- Test fixtures need a manual `cleanup()`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
