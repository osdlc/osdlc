/**
 * The verb table — the git invocations this library knows, as data. Two are
 * elsewhere: `--version` in `./git-version.ts` and the `cat-file` batch reads
 * in `./cat-file.ts`.
 *
 * A {@link GitVerb} pairs the argv to run with the exit codes that mean
 * "absent" for that invocation and the function that reads the result.
 * Nothing here spawns anything, so the same definitions drive the synchronous
 * `Git` client and the asynchronous CLI backend. Adding a verb means adding it
 * here once.
 *
 * {@link gate} is the single place a git result becomes either a value or a
 * thrown failure. Both clients call it, so they cannot disagree.
 *
 * `GitVerb` and `gate` are internal: the package entries do not export them.
 */

import { normalize } from 'node:path'

import { CommandFailed, notAnOption, runFailed, type CommandResult } from '@osdlc/command-seam'

import { FailureError } from '@osdlc/result'

import {
  describeGitFailure,
  gitFailureError,
  thrownGitFailure,
  UnreadableLine,
  type GitFailure,
} from './failure.ts'
import type { GitFeature } from './features.ts'

/**
 * One git invocation: what to run, which exits are answers, and how to read
 * what came back.
 */
export interface GitVerb<T> {
  argv: string[]
  /** Written to the child's stdin when set. */
  input?: string | undefined
  /**
   * Environment entries the verb needs, set over the client's and the call's
   * `env`. A verb whose parser reads git's messages can set `LC_ALL=C` here,
   * so that it reads English. An `undefined` value removes the variable from the
   * child's environment (see `CommandRunOptions.env` in @osdlc/command-seam):
   * `diffText` and `diffAddedFile` remove `GIT_DIFF_OPTS` this way.
   */
  env?: Readonly<Record<string, string | undefined>> | undefined
  /**
   * Exit codes that mean "asked and answered: not there" for this verb — not
   * "git failed". `config --get` exits 1 for an unset key, `cat-file -e` exits
   * 1 for a missing object. Those codes reach {@link GitVerb.parse}, which
   * turns them into the verb's absence value; any other non-zero exit throws.
   *
   * A mutation declares `[]`: nothing about a failed `push` is an answer,
   * unless the verb declares a code whose failure is an answer (see its own
   * `absent`). That is the whole checked/unchecked distinction, so there is
   * no `checked` flag to contradict it.
   */
  absent: readonly number[]
  /**
   * `argv` is the invocation that produced `result` — the verb's own argv
   * behind whatever repository binding the client added. A parse that raises
   * its own {@link CommandFailed} must report that, not {@link GitVerb.argv},
   * so every failure names the command that ran.
   */
  parse(result: CommandResult, argv: string[]): T
  /**
   * The git feature this argv needs, from the table in `./features.ts`. The
   * client probes the git version (once per runner) before it runs a verb
   * that sets this, and runs {@link GitVerb.fallback} or throws the
   * `unsupported-git` failure when the git is too old. A verb without it
   * never probes.
   */
  needs?: GitFeature | undefined
  /**
   * The verb to run instead on a git older than `needs` requires. It is used
   * only when the feature's table entry has a `fallback`, so a verb cannot
   * fall back where the table says no fallback exists.
   */
  fallback?: GitVerb<T> | undefined
}

/**
 * Turn one git result into a value or a thrown failure: a `FailureError`
 * carrying the classified `GitFailure`, whose `cause` is the `CommandFailed`.
 *
 * The one place the library throws on an exit code, shared by both clients so
 * they cannot disagree. A parse can raise its own `CommandFailed` for output
 * it cannot read (`aheadBehind`, the integration verbs); it is handed the same
 * argv this reports. The `CommandFailed` is the `failure.cause`; a caller
 * that must tell which git call failed reads `e.failure.argv`.
 *
 * `argv` overrides what the error reports. Both clients pass the argv they
 * actually ran, so a failure from a repository-bound client names its store.
 *
 * A result the seam flagged `neverExited` — `git` missing from PATH, a
 * timeout kill, an abort — is a failure whatever the verb declares: its
 * `exitCode` is the seam's stand-in `1`, and 1 is the absence code of half
 * this table (`configGet`, `resolveRef`, `mergeBase`, `checkIgnore`,
 * `isAncestor`, `grep`, `revParse`). Read as an absence it would answer "no
 * such key / ref / match" for a git that never ran.
 *
 * A result flagged `outputIncomplete` is a failure too. The child exited, but
 * the runner stopped reading at the output cap (`maxOutputBytes`) or at a
 * timeout, so a parse would read cut-short output as the whole answer.
 */
export function gate<T>(verb: GitVerb<T>, result: CommandResult, argv?: string[]): T {
  try {
    if (runFailed(result, (r) => verb.absent.includes(r.exitCode))) {
      throw new CommandFailed(argv ?? verb.argv, result)
    }
    return verb.parse(result, argv ?? verb.argv)
  } catch (error) {
    // Throw the classified failure, for a parse's own `CommandFailed` too.
    // Its `cause` is the `CommandFailed`.
    throw gitFailureError(error)
  }
}

/**
 * Gate for a bytes runner's result: returns it, or throws a `FailureError`
 * with the classified `GitFailure` on a non-zero exit, `neverExited` or
 * `outputIncomplete`. The `CommandFailed` cause holds stdout decoded as UTF-8.
 */
export function gateBytes(result: CommandResult<Buffer>, argv: string[]): CommandResult<Buffer> {
  try {
    if (runFailed(result)) throw new CommandFailed(argv, result)
    return result
  } catch (error) {
    throw gitFailureError(error)
  }
}

/**
 * The bytes runner a client runs `rawBytes` on: the `bytesRunner` passed,
 * else the default spawn, but only when no `runner` was passed either.
 * `undefined` means the client throws `UnsupportedRequest` from its bytes
 * calls. See the `Git` constructor.
 */
export function bytesRunnerFor<B>(
  opts: { runner?: unknown; bytesRunner?: B | undefined },
  spawnDefault: () => B,
): B | undefined {
  return opts.bytesRunner ?? (opts.runner === undefined ? spawnDefault() : undefined)
}

/**
 * Environment entries for a git child: a value sets the variable, and
 * `undefined` removes it from what the child inherits (see
 * `CommandRunOptions.env` in @osdlc/command-seam). The client, backend and
 * call `env` options all take this shape.
 */
export type GitEnv = Record<string, string | undefined>

/**
 * A client-level environment bag under a per-call one, or `undefined` when
 * neither is set (so the runner inherits the parent environment untouched
 * rather than being handed an empty object). A per-call `undefined` removes a
 * variable the client sets, as it removes an inherited one.
 *
 * Shared by `Git` and `cliBackend` so the precedence rule has one definition.
 */
export function mergeEnv(base: GitEnv | undefined, call: GitEnv | undefined): GitEnv | undefined {
  if (base === undefined) return call
  if (call === undefined) return base
  return { ...base, ...call }
}

/** One git config setting, `[key, value]`, as `-c <key>=<value>` passes it. */
export type GitConfigEntry = readonly [key: string, value: string]

/**
 * The `-c <key>=<value>` options for `entries`, in order, to go before the
 * git command. git reads a `-c` after every config file and environment
 * variable, so these win over the repository's config, and a later entry
 * wins over an earlier one for the same key. Shared by `Git` and
 * `cliBackend`, which put the client's entries before the call's.
 *
 * A key that is empty, has no `.`, starts with `-` or holds `=` or a newline
 * throws a `TypeError` before git runs: git would split `a=b=c` at the first
 * `=` and read a different key.
 */
export function configPrefix(entries: readonly GitConfigEntry[] | undefined): string[] {
  const argv: string[] = []
  for (const [key, value] of entries ?? []) {
    if (
      key === '' ||
      !key.includes('.') ||
      key.startsWith('-') ||
      key.startsWith('.') ||
      key.endsWith('.') ||
      /[=\n]/.test(key)
    ) {
      throw new TypeError(
        `typed-git: config: key must be <section>.<name>, without "=" (got ${JSON.stringify(key)})`,
      )
    }
    argv.push('-c', `${key}=${value}`)
  }
  return argv
}

/**
 * Split a variadic `revParse` call into its string args and a trailing
 * options object, when there is one. Shared by `Git` and `AsyncGit`.
 */
export function splitTrailingOptions<O extends object>(
  args: ReadonlyArray<string | O>,
): [string[], O] {
  const last = args[args.length - 1]
  if (last !== undefined && typeof last !== 'string') {
    return [args.slice(0, -1) as string[], last]
  }
  return [args as string[], {} as O]
}

/**
 * The `--git-dir=` / `--work-tree=` flags that bind an invocation to one
 * repository, or `[]` when neither is set. Shared by `Git` and `cliBackend`.
 */
export function repoPrefix(gitDir: string | undefined, workTree: string | undefined): string[] {
  const prefix: string[] = []
  if (gitDir !== undefined) prefix.push(`--git-dir=${gitDir}`)
  if (workTree !== undefined) prefix.push(`--work-tree=${workTree}`)
  return prefix
}

/** One row of `git worktree list --porcelain`. */
export interface Worktree {
  /** Absolute path of the worktree, in Node's form (`C:\x` on Windows, not git's `C:/x`). */
  path: string
  /** HEAD sha, or null for an entry that reports none (a bare store). */
  head: string | null
  /** Checked-out branch shortname, or null when detached. */
  branch: string | null
  detached: boolean
  /**
   * The entry is a bare repository — git printed a literal `bare` line for it.
   *
   * Read from that line rather than inferred from `head === null`: an
   * unborn-HEAD checkout reports `HEAD 0000000000000000000000000000000000000000`,
   * and a prunable entry keeps the HEAD it had.
   */
  bare: boolean
  /** `git worktree lock` was run on the entry; `prune` skips it and `remove` refuses it. */
  locked: boolean
  /**
   * The reason given to `git worktree lock --reason`, or null when none was.
   * On git 2.36 or later it is the reason as written, newlines and all (read
   * from `worktree list --porcelain -z`). On older git it is the newline
   * porcelain's text: git C-quotes a reason holding a newline or other
   * special characters, and the quotes stay.
   */
  lockReason: string | null
}

/** One row of `git ls-remote`. */
export interface RemoteRef {
  sha: string
  ref: string
}

/** One row of a `--name-status` diff. */
export interface DiffEntry {
  /**
   * The status token, verbatim: `M`, `A`, `D`, and the similarity-scored
   * `R100` / `C085` a rename or copy carries. A caller that wants the letter
   * writes `status[0]`; a truncating library would lose the score for good.
   */
  status: string
  /**
   * The path the status is about. For a rename or copy, the destination —
   * where the file is now.
   */
  path: string
  /**
   * The source path of a rename or copy, and absent on every other status.
   *
   * An `R`/`C` record is three fields, so the source is there to report.
   * Present iff `status` starts with `R` or `C`.
   */
  from?: string
}

// ── parse helpers ───────────────────────────────────────────────────────────

// A parser only ever sees exit 0 or one of the verb's declared `absent` codes
// — the gate has already rejected everything else — so a non-zero exit here
// means absence, never failure.

/** Trimmed stdout, or null on a declared absence or an empty result. */
function trimmedOrNull(r: CommandResult): string | null {
  if (r.exitCode !== 0) return null
  const out = r.stdout.trim()
  return out === '' ? null : out
}

/**
 * A path git printed, in the form Node's own paths take. Git for Windows
 * prints `C:/x/y`, where `node:path` gives `C:\x\y`, so a caller comparing
 * the two would see two paths. Elsewhere git's path is already that form.
 */
function nativePath(path: string): string {
  return process.platform === 'win32' ? normalize(path) : path
}

/**
 * The one path git printed, as a {@link nativePath}, or null on a declared
 * absence or a blank result. Only the line's own ending is dropped: a folder
 * name can end in a space.
 */
function pathOrNull(r: CommandResult): string | null {
  if (r.exitCode !== 0 || r.stdout.trim() === '') return null
  return nativePath(r.stdout.replace(/\r?\n$/, ''))
}

/** Non-blank lines of a command's stdout, verbatim. */
export function splitLines(out: string): string[] {
  return out.split('\n').filter((l) => l.trim() !== '')
}

/** Non-blank stdout lines, empty array on a declared absence. Verbatim. */
function lines(r: CommandResult): string[] {
  if (r.exitCode !== 0) return []
  return splitLines(r.stdout)
}

/** {@link lines}, with each line trimmed — for output that pads its values. */
function trimmedLines(r: CommandResult): string[] {
  return lines(r).map((l) => l.trim())
}

/**
 * NUL-separated fields, empties dropped — the parser for every `-z` verb.
 *
 * `-z` exists because git's default output quotes a path containing a space,
 * a quote or a non-ASCII byte (`"docs/a b.md"`), and a line-splitting caller
 * silently reads the quotes as part of the name. NUL has no such escape, so
 * this is the only split that is right for paths.
 */
function nulFields(r: CommandResult): string[] {
  return r.stdout.split('\x00').filter((f) => f !== '')
}

/**
 * `--name-status -z` records into {@link DiffEntry} rows.
 *
 * A plain record is two fields — `M \0 path` — but a rename or copy is three:
 * `R100 \0 oldPath \0 newPath`. A parser that pairs fields two at a time
 * desynchronizes on the first rename and mislabels every record after it.
 * Shared with `diffTree`, which emits the same records.
 */
function nameStatusEntries(r: CommandResult): DiffEntry[] {
  const fields = nulFields(r)
  const out: DiffEntry[] = []
  for (let i = 0; i < fields.length;) {
    const status = fields[i]!
    // R/C carry a similarity score and both paths; the destination is at +2.
    const renamed = status.startsWith('R') || status.startsWith('C')
    const path = fields[i + (renamed ? 2 : 1)]
    if (path === undefined) break // truncated trailing record: no path to report
    // `from` is set only for R/C, so a plain record deep-equals `{status, path}`.
    out.push(renamed ? { status, path, from: fields[i + 1]! } : { status, path })
    i += renamed ? 3 : 2
  }
  return out
}

/** A mutation's result carries no value. */
function nothing(): void {}

/** No exit code is an answer here — the gate throws on any non-zero exit. */
const NONE: readonly number[] = []

/**
 * Refuse a ref, remote, URL, path, pattern or config-key positional that
 * starts with `-`.
 *
 * git reads such a value as an option. `--upload-pack=<cmd>` given as a remote
 * runs `<cmd>`. The check throws a `TypeError` before anything spawns, so
 * `try` and `soft` let it through. Write `./-name` for a path that starts with
 * `-`, and `@{-1}` for the previous branch.
 */
export function positional(verb: string, param: string, value: string): string {
  const message = (v: string) =>
    `typed-git: ${verb}: ${param} must not start with "-" (got ${JSON.stringify(v)})`
  return notAnOption(value, (v) => new TypeError(message(v)))
}

/**
 * A config key for the `config` reads, {@link configAdd} and
 * {@link configUnsetAll}: {@link positional}, plus a section and a name.
 *
 * For a read of a key with no `.`, or one that starts or ends with `.`, git
 * exits 1. That is the code the reads take as "unset", so a typo would read as
 * no value. `--add` and `--unset-all` exit 2 for one. The check throws a
 * `TypeError` for all of them instead, before anything spawns.
 */
function configKey(verb: string, key: string): string {
  positional(verb, 'key', key)
  if (!key.includes('.') || key.startsWith('.') || key.endsWith('.')) {
    throw new TypeError(
      `typed-git: ${verb}: key must be <section>.<name> (got ${JSON.stringify(key)})`,
    )
  }
  return key
}

/**
 * A `--depth` value, refused with a `TypeError` unless it is a positive safe
 * integer. git rejects the others too, but only after it runs.
 */
function depthArg(verb: string, depth: number): string {
  if (!Number.isSafeInteger(depth) || depth < 1) {
    throw new TypeError(
      `typed-git: ${verb}: depth must be a positive integer (got ${shown(depth)})`,
    )
  }
  return `--depth=${depth}`
}

/** {@link positional}, for an optional value. */
function optionalPositional(
  verb: string,
  param: string,
  value: string | undefined,
): string | undefined {
  return value === undefined ? undefined : positional(verb, param, value)
}

/**
 * Appends `[rev] [--] [paths]` to an argv. `--` follows a rev even with no
 * paths, so git never reads the rev as a path: a branch `next` beside a
 * folder `next/` would otherwise fail as "ambiguous argument". See
 * {@link pushRevsAndPaths} for several revision tokens.
 */
function pushRevAndPaths(
  argv: string[],
  rev: string | undefined,
  paths: readonly string[] | undefined,
): void {
  pushRevsAndPaths(argv, rev === undefined ? [] : [rev], paths)
}

/**
 * Appends `[revs…] [--] [paths]` to an argv whose git command reads
 * revisions and then paths (`log`, `rev-list`, `diff`, `diff-tree`, `grep`,
 * `reset`). `--` is passed once, when there is a revision token or a path,
 * so git never reads a revision as a path.
 *
 * Not for the commands that take no paths and reject or misread `--`:
 * `merge-base`, `cherry`, `cat-file`, `rev-parse` and `revert`. Measured on
 * git 2.43, they never read a revision as a path, so they need no fence.
 */
function pushRevsAndPaths(
  argv: string[],
  revs: readonly string[],
  paths: readonly string[] | undefined,
): void {
  argv.push(...revs)
  if (revs.length > 0 || (paths !== undefined && paths.length > 0)) argv.push('--')
  argv.push(...(paths ?? []))
}

/**
 * The `git diff` flags that pin patch text against the user's git settings:
 * no colour codes, no external diff tool, no textconv conversion, the `a/`
 * and `b/` prefixes, paths that are not cut to the cwd, a submodule change as
 * a `Subproject commit` patch, and no context lines between hunks
 * (`diff.interHunkContext`), so nearby hunks are not merged. The context is
 * {@link unifiedArg}'s.
 */
const PLAIN_PATCH: readonly string[] = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--no-relative',
  '--submodule=short',
  '--inter-hunk-context=0',
]

/**
 * The child env of the patch verbs: `GIT_DIFF_OPTS` removed, because git
 * reads a `-u<n>` or `--unified=<n>` there over the `--unified` flag. The
 * `undefined` value removes it (see `CommandRunOptions.env` in
 * @osdlc/command-seam).
 */
const PLAIN_PATCH_ENV: Readonly<Record<string, string | undefined>> = Object.freeze({
  GIT_DIFF_OPTS: undefined,
})

/** The lines of context {@link diffText} and {@link diffAddedFile} print by default. */
const DEFAULT_CONTEXT = 3

/**
 * `--unified=<context>`, or the default when `context` is undefined. Throws
 * `TypeError` when `context` is not a non-negative safe integer; `verb` names
 * the caller in the message.
 */
function unifiedArg(verb: string, context: number | undefined): string {
  return countArg(verb, 'context', 'unified', context ?? DEFAULT_CONTEXT)
}

/**
 * `--<flag>=<n>` for the option `name`. Throws `TypeError` when `n` is not a
 * safe integer of at least `least`: git reads `-1` as no limit and refuses
 * `NaN` only once it runs. The Rust twin takes a `usize`, which holds no such
 * value.
 */
function countArg(verb: string, name: string, flag: string, n: number, least: 0 | 1 = 0): string {
  if (!Number.isSafeInteger(n) || n < least) {
    const kind = least === 0 ? 'a non-negative' : 'a positive'
    throw new TypeError(`typed-git: ${verb}: ${name} must be ${kind} integer (got ${shown(n)})`)
  }
  return `--${flag}=${n}`
}

/** `--max-count=<n>`, checked as {@link countArg} checks it. */
function maxCountArg(verb: string, n: number): string {
  return countArg(verb, 'maxCount', 'max-count', n)
}

/**
 * A bad option value for an error message: a number as `String` prints it, so
 * `NaN` and `Infinity` read as themselves (`JSON.stringify` prints `null`), and
 * anything else as JSON, so a string keeps its quotes.
 */
function shown(value: unknown): string {
  return typeof value === 'number' ? String(value) : JSON.stringify(value)
}

/** One or more ASCII digits: a count or a line number as git prints it. */
const DIGITS = /^[0-9]+$/

/** The child env that makes git print English, whatever the caller's locale. */
const C_LOCALE: Readonly<Record<string, string>> = Object.freeze({ LC_ALL: 'C' })

// ── queries ─────────────────────────────────────────────────────────────────

/**
 * A file's content at a rev (`git show <rev>:<relPath> --`), null if absent.
 * The `--` makes `<rev>:<relPath>` a revision only: without it, a work-tree
 * path spelled the same (a folder `HEAD:docs` holding `a.md`) makes git stop
 * on "both revision and filename", exit 128, which would read as absent. The
 * cost: git then reports a missing path as `bad revision` rather than "path
 * does not exist".
 *
 * `absent: [128]` is the closest git allows. git exits 128 both for "no such
 * path in that tree" and for "not a repository", so this verb cannot separate
 * absence from breakage.
 */
export function showAtRev(rev: string, relPath: string): GitVerb<string | null> {
  return {
    argv: ['show', `${positional('showAtRev', 'rev', rev)}:${relPath}`, '--'],
    absent: [128],
    // NOT trimmedOrNull: file content is returned verbatim, trailing newline
    // included, because a caller round-tripping a blob must get its bytes.
    parse: (r) => (r.exitCode === 0 ? r.stdout : null),
  }
}

/**
 * A file's content at a rev (`git show <rev>:<relPath> --`), and a throw when
 * it is not there.
 *
 * The same argv as {@link showAtRev}, with `absent: []`. Use it when a missing
 * file is an error: a path that is not in that tree throws the classified
 * failure, as does a rev that does not resolve or a broken repository, rather
 * than all three reading as `null`. It has no `soft` form, because it has no
 * absence value.
 */
export function showAtRevChecked(rev: string, relPath: string): GitVerb<string> {
  return {
    argv: ['show', `${positional('showAtRevChecked', 'rev', rev)}:${relPath}`, '--'],
    absent: NONE,
    // Verbatim, as for showAtRev.
    parse: (r) => r.stdout,
  }
}

/**
 * Trimmed `git rev-parse <args>` output, for a query no other verb covers.
 *
 * `absent: [1]`, the code `rev-parse --verify --quiet <ref>` returns for a ref
 * that does not resolve. {@link resolveRef} passes those flags for you; reach
 * for it rather than spelling them here.
 *
 * `absent: [1]` is about refs. For a non-ref query — `--is-inside-work-tree`,
 * `--show-toplevel`, `--git-common-dir` — git exits 128 outside a repository
 * and this throws rather than answering `null`. Use `git.try.revParse(...)`
 * with an explicit `!ok` branch, or {@link topLevel} / {@link gitCommonDir},
 * for which "not a repository" is the answer.
 */
export function revParse(...args: string[]): GitVerb<string | null> {
  return { argv: ['rev-parse', ...args], absent: [1], parse: trimmedOrNull }
}

/**
 * The sha `ref` resolves to (`rev-parse --verify --quiet`), or null when it
 * does not resolve.
 *
 * `absent: [1]` — an unborn HEAD, a branch that does not exist, a tag that was
 * never fetched. An unreadable store exits 128 and throws, so absence stays
 * separable from breakage. That is why `resolveRef("HEAD")` is the way to check
 * that a repository is readable. {@link objectExists} is not; see there.
 */
export function resolveRef(ref: string): GitVerb<string | null> {
  return {
    argv: ['rev-parse', '--verify', '--quiet', positional('resolveRef', 'ref', ref)],
    absent: [1],
    parse: trimmedOrNull,
  }
}

/**
 * HEAD's shortname (`rev-parse --abbrev-ref HEAD`).
 *
 * Reports the literal string `"HEAD"` on a detached HEAD, where
 * {@link currentBranch} reports `null`. Pick by what the caller wants to
 * print: a name that is always a string, or a branch or nothing.
 *
 * `absent: []` — an unborn HEAD exits 128, as does a non-repository, so both
 * throw.
 */
export function headRef(): GitVerb<string | null> {
  return {
    argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
    absent: NONE,
    parse: trimmedOrNull,
  }
}

/**
 * Absolute repo top-level directory, or null outside a repo. It is in Node's
 * form, as are {@link gitCommonDir}, {@link gitDir} and {@link worktrees}
 * paths: `C:\x` on Windows, where git prints `C:/x`.
 *
 * `absent: [128]`: for this question "not a repository" is a real answer,
 * so `if (!git.topLevel())` is the usual "am I in a repo?" check. Most
 * other verbs throw there — see {@link lsFiles}.
 */
export function topLevel(): GitVerb<string | null> {
  return { argv: ['rev-parse', '--show-toplevel'], absent: [128], parse: pathOrNull }
}

/**
 * The shared `.git` dir (worktree-aware) as an absolute path, or null outside
 * a repo.
 *
 * `--path-format=absolute` is passed for you: bare `--git-common-dir` answers
 * relative to the cwd — literally `.git` from a primary checkout — which a
 * caller then has to re-anchor.
 *
 * "Not a repository" is an answer here (`absent: [128]`); a variadic
 * `revParse("--git-common-dir")` throws there. Reach for this verb.
 */
export function gitCommonDir(): GitVerb<string | null> {
  return {
    argv: ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    absent: [128],
    parse: pathOrNull,
  }
}

/**
 * This worktree's own `.git` dir as an absolute path, or null outside a repo
 * (`rev-parse --absolute-git-dir`).
 *
 * In a linked worktree it is `<common>/worktrees/<name>`, not the shared dir
 * {@link gitCommonDir} gives. Per-worktree state lives here: a rebase in
 * progress is a `rebase-merge` or `rebase-apply` directory in it.
 *
 * `absent: [128]`, as for {@link gitCommonDir}: "not a repository" is an answer.
 */
export function gitDir(): GitVerb<string | null> {
  return { argv: ['rev-parse', '--absolute-git-dir'], absent: [128], parse: pathOrNull }
}

/**
 * The full refname a symbolic ref points at, or null when it is not one.
 *
 * `absent: [128]` because "not a symbolic ref" is the common, meaningful
 * answer, not a failure: `refs/remotes/<remote>/HEAD` is unset in any clone
 * made before the remote had a default branch, and in every repository whose
 * remote HEAD was never fetched. A caller asking for a default branch handles
 * the null by probing instead.
 *
 * A caller wanting the branch name strips the `refs/remotes/<remote>/` prefix
 * rather than taking the last segment: the name may contain slashes.
 */
export function symbolicRef(ref: string): GitVerb<string | null> {
  return {
    argv: ['symbolic-ref', positional('symbolicRef', 'ref', ref)],
    absent: [128],
    parse: trimmedOrNull,
  }
}

/**
 * Current branch shortname, or null when detached.
 *
 * `absent: []` — a detached HEAD exits 0 with empty stdout, so absence never
 * needs an exit code here. An unborn branch, in a repo with no commits, has a
 * name and is printed. Outside a repo git exits 128, which throws.
 * {@link headRef} is the variant that prints `"HEAD"` when detached instead of
 * answering `null`.
 */
export function currentBranch(): GitVerb<string | null> {
  return { argv: ['branch', '--show-current'], absent: NONE, parse: trimmedOrNull }
}

/** Options for {@link statusPorcelain}. */
export interface StatusPorcelainOptions {
  /**
   * Pathspecs, passed after `--`. Narrows the report to one subtree.
   */
  paths?: string[] | undefined
}

/**
 * `git status --porcelain --untracked-files=normal` lines; empty array on a
 * clean tree, and a throw outside a repository (exit 128).
 *
 * Verbatim: the first two columns are the status, so ` M f.ts` (unstaged
 * modification) must not be trimmed down to `M f.ts` (staged one).
 *
 * `--untracked-files=normal` overrides a `status.showUntrackedFiles=no` in
 * the user's config, which would hide untracked files from a dirty check
 * while `git worktree remove` still deletes them. An untracked directory is
 * one `?? dir/` line, as git shows it by default; {@link statusEntries}
 * lists each file.
 */
export function statusPorcelain(opts: StatusPorcelainOptions = {}): GitVerb<string[]> {
  const argv = ['status', '--porcelain', '--untracked-files=normal']
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return {
    argv,
    absent: NONE,
    // A CRLF-terminated line keeps no stray \r for callers to strip.
    parse: (r) => lines(r).map((l) => l.replace(/\r$/, '')),
  }
}

/** One `git status --porcelain -z` record. */
export interface StatusEntry {
  /** Index status column. */
  x: string
  /** Worktree status column. */
  y: string
  /** The path; for a rename or copy, the destination. */
  path: string
}

/** Options for {@link statusEntries}. */
export interface StatusEntriesOptions {
  /**
   * `--ignored`: report ignored files too, as entries whose `x` and `y` are
   * both `'!'`. This verb always passes `--untracked-files=all`, so each
   * ignored file is its own entry, inside an ignored directory too.
   */
  ignored?: boolean | undefined
}

/**
 * Every changed or untracked file as a {@link StatusEntry}
 * (`git status --porcelain -z --untracked-files=all`, plus `--ignored` with
 * `ignored`). Untracked directories are expanded to their files. Paths are
 * verbatim, never quoted, and a rename or copy yields one entry (its source
 * path is dropped). Empty on a clean tree; throws outside a repository.
 *
 * Paths are decoded as UTF-8, so a name that is not valid UTF-8 comes back
 * with U+FFFD in it. Read such names through `rawBytesChecked`.
 */
export function statusEntries(opts: StatusEntriesOptions = {}): GitVerb<StatusEntry[]> {
  const argv = ['status', '--porcelain', '-z', '--untracked-files=all']
  if (opts.ignored === true) argv.push('--ignored')
  return {
    argv,
    absent: NONE,
    parse(r) {
      const fields = nulFields(r)
      const out: StatusEntry[] = []
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i]!
        if (f.length < 4) continue
        const x = f[0]!
        const y = f[1]!
        out.push({ x, y, path: f.slice(3) })
        // A rename or copy in either column (a worktree rename of an
        // intent-to-add file sets Y) is followed by its source field.
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++
      }
      return out
    },
  }
}

/** Options for {@link statusReport}. */
export interface StatusReportOptions {
  /** Pathspecs, passed after `--`, so a large tree is not walked. */
  paths?: string[] | undefined
  /**
   * `--untracked-files=<mode>`: `'all'` (the default here) lists each
   * untracked file, `'normal'` lists an untracked folder as one `dir/` entry,
   * and `'no'` leaves untracked files out. Always passed, so
   * `status.showUntrackedFiles` in the user's config cannot hide them.
   */
  untrackedFiles?: 'all' | 'normal' | 'no' | undefined
  /**
   * `--ignored`: report ignored files too, as entries of kind `'ignored'`.
   * With `untrackedFiles: 'all'` each file in an ignored folder is its own
   * entry.
   */
  ignored?: boolean | undefined
  /**
   * `--no-renames`: a staged rename reads as a delete plus an add. Without
   * it rename detection is pinned on (`--renames`), whatever `status.renames`
   * says.
   */
  noRenames?: boolean | undefined
  /** `--ignore-submodules=<when>`. See {@link IgnoreSubmodules}. */
  ignoreSubmodules?: IgnoreSubmodules | undefined
}

/** The state of a submodule entry, from the `S<c><m><u>` field of a status record. */
export interface SubmoduleStatus {
  /** The submodule's checked-out commit differs from the one recorded. */
  commitChanged: boolean
  /** The submodule has modified tracked files. */
  modified: boolean
  /** The submodule has untracked files. */
  untracked: boolean
}

/** One path in a {@link StatusReport}. */
export interface StatusReportEntry {
  /**
   * The record kind: `'changed'` (`1`), `'renamed'` (`2`, a rename or copy),
   * `'unmerged'` (`u`), `'untracked'` (`?`) or `'ignored'` (`!`).
   */
  kind: 'changed' | 'renamed' | 'unmerged' | 'untracked' | 'ignored'
  /** Repository-relative, forward-slashed, never quoted. For a rename, the new path. */
  path: string
  /** For a rename or copy, the path it came from; otherwise null. */
  from: string | null
  /**
   * The index (staged) column, as porcelain v2 writes it: `.` for no change,
   * otherwise `M`, `T`, `A`, `D`, `R`, `C`, or for an unmerged path its side
   * (`U`, `A`, `D`). `?` for untracked and `!` for ignored.
   */
  x: string
  /** The worktree column, in the same letters as `x`. */
  y: string
  /** The index differs from HEAD for this path (not for an unmerged path). */
  staged: boolean
  /** The working tree differs from the index for this path (not for an unmerged path). */
  unstaged: boolean
  /** Neither tracked nor ignored. */
  untracked: boolean
  /** A merge left both sides here unresolved. */
  unmerged: boolean
  /** The rename or copy score, `R100` or `C75`; null for every other entry. */
  score: string | null
  /** For a submodule, its state; null for any other path. */
  submodule: SubmoduleStatus | null
}

/** {@link statusReport}'s answer: where HEAD is, what it tracks, and what changed. */
export interface StatusReport {
  /** The checked-out branch, short name; null when HEAD is detached. */
  branch: string | null
  /**
   * HEAD's commit; null on an unborn branch (a repository with no commit
   * yet, or an orphan branch), where git writes `(initial)`.
   */
  head: string | null
  /** The upstream this branch tracks (`origin/main`); null when it has none. */
  upstream: string | null
  /**
   * Commits on this branch the upstream lacks. Null when there is no
   * upstream, or the upstream ref is gone, which is not the same as zero.
   */
  ahead: number | null
  /** Commits on the upstream this branch lacks; null as for `ahead`. */
  behind: number | null
  /** One entry per path that is not clean. Empty on a clean tree. */
  entries: StatusReportEntry[]
}

const UNTRACKED_MODES: ReadonlySet<string> = new Set(['all', 'normal', 'no'])

/**
 * Branch, upstream, ahead/behind and per-path state in one call
 * (`git status --porcelain=v2 --branch -z --untracked-files=<mode>
 * --renames --ahead-behind`).
 *
 * porcelain v2 is the format git documents as stable for machines, and `-z`
 * keeps a path with a space, a newline or a quote exact. `--untracked-files`,
 * `--renames` and `--ahead-behind` are always passed, so `status.showUntrackedFiles`,
 * `status.renames` and `status.aheadBehind` cannot change the answer.
 *
 * A merge or rebase under way is not in this output; ask
 * {@link Git.repoState} for it.
 *
 * `absent: []`; throws outside a repository (exit 128). Paths are decoded as
 * UTF-8.
 */
export function statusReport(opts: StatusReportOptions = {}): GitVerb<StatusReport> {
  const mode = opts.untrackedFiles ?? 'all'
  if (!UNTRACKED_MODES.has(mode)) {
    throw new TypeError(
      `typed-git: statusReport: untrackedFiles must be all, normal or no (got ${JSON.stringify(mode)})`,
    )
  }
  const argv = [
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    `--untracked-files=${mode}`,
    opts.noRenames ? '--no-renames' : '--renames',
    '--ahead-behind',
  ]
  if (opts.ignored === true) argv.push('--ignored')
  argv.push(...ignoreSubmodulesArg('statusReport', opts.ignoreSubmodules))
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      const report = parseStatusV2(r.stdout)
      // Output this verb cannot read throws, rather than dropping a path.
      if (report === null) throw new CommandFailed(ranArgv, r)
      return report
    },
  }
}

/** A column of a `1` or `2` record's `XY`: `.` for no change, or a change letter. */
const CHANGE_CODES: ReadonlySet<string> = new Set(['.', 'M', 'T', 'A', 'D', 'R', 'C'])

/** The `XY` of a `u` record: which sides added, deleted or modified the path. */
const CONFLICT_CODES: ReadonlySet<string> = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/** A `2` record's `<X><score>`: `R` or `C`, then a similarity from 0 to 100. */
const SCORE = /^[RC](?:100|[1-9]?[0-9])$/

/** The first `count` space-separated fields of `record`, then the rest whole (a path may hold spaces). */
function splitFields(record: string, count: number): string[] | null {
  const out: string[] = []
  let at = 0
  for (let i = 0; i < count; i++) {
    const sp = record.indexOf(' ', at)
    if (sp < 0) return null
    out.push(record.slice(at, sp))
    at = sp + 1
  }
  out.push(record.slice(at))
  return out
}

function submoduleField(sub: string): SubmoduleStatus | null {
  if (!sub.startsWith('S')) return null
  return { commitChanged: sub[1] === 'C', modified: sub[2] === 'M', untracked: sub[3] === 'U' }
}

/**
 * Parse `status --porcelain=v2 --branch -z`, or `null` for output it cannot
 * read: a `1`, `2` or `u` record with too few fields or an `XY` code git does
 * not print, a `2` record without its score or its source path. A `2` record
 * is the one that spans two NUL fields: the source path follows in its own
 * field. A record of a kind it does not know is skipped, so a newer git's
 * additions do not fail it.
 */
export function parseStatusV2(stdout: string): StatusReport | null {
  const report: StatusReport = {
    branch: null,
    head: null,
    upstream: null,
    ahead: null,
    behind: null,
    entries: [],
  }
  const fields = stdout.split('\x00')
  for (let i = 0; i < fields.length; i++) {
    const record = fields[i]!
    if (record === '') continue
    const space = record.indexOf(' ')
    if (space < 0) continue
    const kind = record.slice(0, space)
    if (kind === '#') {
      const header = splitFields(record, 2)
      if (header === null) continue
      const [, key, value] = header as [string, string, string]
      if (key === 'branch.oid') report.head = value === '(initial)' ? null : value
      else if (key === 'branch.head') report.branch = value === '(detached)' ? null : value
      else if (key === 'branch.upstream') report.upstream = value
      else if (key === 'branch.ab') {
        const m = /^\+([0-9]+) -([0-9]+)$/.exec(value)
        if (m !== null) {
          report.ahead = Number(m[1])
          report.behind = Number(m[2])
        }
      }
      continue
    }
    if (kind === '?' || kind === '!') {
      const path = record.slice(2)
      const untracked = kind === '?'
      report.entries.push({
        kind: untracked ? 'untracked' : 'ignored',
        path,
        from: null,
        x: kind,
        y: kind,
        staged: false,
        unstaged: false,
        untracked,
        unmerged: false,
        score: null,
        submodule: null,
      })
      continue
    }
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <score> <path>\0<from>
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    const width = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : -1
    if (width < 0) continue
    const f = splitFields(record, width)
    if (f === null || f[width] === '') return null
    const xy = f[1]!
    const unmerged = kind === 'u'
    const renamed = kind === '2'
    if (unmerged ? !CONFLICT_CODES.has(xy) : xy.length !== 2) return null
    const x = xy[0]!
    const y = xy[1]!
    if (!unmerged && !(CHANGE_CODES.has(x) && CHANGE_CODES.has(y))) return null
    if (renamed && !SCORE.test(f[8]!)) return null
    // The source path is the next field, which a `2` record must have.
    const from = renamed ? (fields[++i] ?? '') : null
    if (from === '') return null
    report.entries.push({
      kind: unmerged ? 'unmerged' : renamed ? 'renamed' : 'changed',
      path: f[width]!,
      from,
      x,
      y,
      staged: !unmerged && x !== '.',
      unstaged: !unmerged && y !== '.',
      untracked: false,
      unmerged,
      score: renamed ? f[8]! : null,
      submodule: submoduleField(f[2]!),
    })
  }
  return report
}

/**
 * Where `name` lives in the git directory, as an absolute path
 * (`git rev-parse --path-format=absolute --git-path <name>`). In a linked
 * worktree, a per-worktree name (`MERGE_HEAD`, `rebase-merge`, `index`)
 * resolves inside that worktree's own git dir and a shared one (`hooks`,
 * `config`) inside the common dir; `GIT_INDEX_FILE` and `GIT_OBJECT_DIRECTORY`
 * are honoured. The path may not exist. Throws outside a repository.
 */
export function gitPath(name: string): GitVerb<string> {
  return {
    argv: [
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      positional('gitPath', 'name', name),
    ],
    absent: NONE,
    parse: (r) => nativePath(r.stdout.replace(/\r?\n$/, '')),
  }
}

/**
 * {@link gitPath} for several names in one call, in the order given. An empty
 * list throws a `TypeError`: `rev-parse` with nothing to answer prints nothing.
 * Output with a path more or fewer than the names asked for throws, so no path
 * is answered for the wrong name.
 */
export function gitPaths(names: readonly string[]): GitVerb<string[]> {
  if (names.length === 0) throw new TypeError('typed-git: gitPaths: names must not be empty')
  const argv = ['rev-parse', '--path-format=absolute']
  for (const name of names) argv.push('--git-path', positional('gitPaths', 'names', name))
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      const paths = r.stdout
        .split('\n')
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l !== '')
        .map(nativePath)
      if (paths.length !== names.length) throw new CommandFailed(ranArgv, r)
      return paths
    },
  }
}

/**
 * What stops the next commit from being an ordinary one: an operation git
 * stopped part-way for the user to finish, and a detached HEAD. Answered by
 * {@link Git.repoState} from the marker files git leaves in the worktree's
 * own git dir.
 */
export interface RepoState {
  /** `MERGE_HEAD` exists: a merge stopped for the user to finish. */
  merging: boolean
  /** `rebase-merge/`, or `rebase-apply/` without `applying`: a rebase is under way. */
  rebasing: boolean
  /** `rebase-apply/applying` exists: `git am` is under way. */
  applyingMailbox: boolean
  /** `CHERRY_PICK_HEAD` exists: a cherry-pick stopped. */
  cherryPicking: boolean
  /** `REVERT_HEAD` exists: a revert stopped. */
  reverting: boolean
  /** `BISECT_LOG` exists: a bisect is under way. */
  bisecting: boolean
  /** HEAD names a commit, not a branch. */
  detached: boolean
}

/** The marker names {@link RepoState} reads, in the order `repoStateFrom` takes their existence. */
export const REPO_STATE_MARKERS = [
  'MERGE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'rebase-apply/applying',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
] as const

/**
 * A {@link RepoState} from whether each of {@link REPO_STATE_MARKERS} exists
 * and whether HEAD is a symbolic ref. Shared by `Git` and `AsyncGit`.
 */
export function repoStateFrom(exists: readonly boolean[], symbolicHead: boolean): RepoState {
  const [merge, rebaseMerge, rebaseApply, applying, cherryPick, revert, bisect] = exists
  return {
    merging: merge === true,
    rebasing: rebaseMerge === true || (rebaseApply === true && applying !== true),
    applyingMailbox: applying === true,
    cherryPicking: cherryPick === true,
    reverting: revert === true,
    bisecting: bisect === true,
    detached: !symbolicHead,
  }
}

/**
 * Local branch names matching `pattern` (all when omitted). The name is
 * `refs/heads/` stripped, never `%(refname:short)`, which answers
 * `heads/<name>` when a tag shares the name.
 *
 * A line without `refs/heads/` is not a branch and is dropped: on a detached
 * HEAD git lists `(HEAD detached at <sha>)` first, and `(no branch, rebasing
 * <name>)` during a rebase. `--no-column` keeps one name per line, whatever
 * `column.ui` and `column.branch` say.
 */
export function branches(pattern?: string | undefined): GitVerb<string[]> {
  const argv = ['branch', '--list', '--no-column', '--format=%(refname)']
  if (pattern !== undefined) argv.push(positional('branches', 'pattern', pattern))
  return {
    argv,
    absent: NONE,
    parse: (r) =>
      trimmedLines(r)
        .filter((ref) => ref.startsWith('refs/heads/'))
        .map((ref) => ref.slice('refs/heads/'.length)),
  }
}

/**
 * `git worktree list --porcelain -z`, parsed. Throws outside a repository.
 *
 * `-z` (git 2.36) ends each line with NUL, so a path or lock reason holding
 * a newline reads as written. On an older git the client runs the
 * newline-split form instead (the `worktree list -z` row in `./features.ts`),
 * which breaks on such a path and C-quotes such a reason.
 */
export function worktrees(): GitVerb<Worktree[]> {
  return {
    argv: ['worktree', 'list', '--porcelain', '-z'],
    absent: NONE,
    parse: (r) => worktreeRecords(r.stdout.split('\x00')),
    needs: 'worktree list -z',
    fallback: {
      argv: ['worktree', 'list', '--porcelain'],
      absent: NONE,
      parse: (r) => worktreeRecords(r.stdout.split('\n')),
    },
  }
}

/** `worktree list --porcelain` lines, however they were split, into rows. */
function worktreeRecords(lines: readonly string[]): Worktree[] {
  const out: Worktree[] = []
  let cur: Partial<Worktree> | null = null
  const flush = () => {
    if (cur?.path !== undefined) {
      out.push({
        path: cur.path,
        head: cur.head ?? null,
        branch: cur.branch ?? null,
        detached: cur.detached ?? false,
        bare: cur.bare ?? false,
        locked: cur.locked ?? false,
        lockReason: cur.lockReason ?? null,
      })
    }
  }
  for (const line of lines) {
    if (line.startsWith('worktree ')) {
      flush()
      cur = { path: nativePath(line.slice('worktree '.length)) }
    } else if (cur !== null && line.startsWith('HEAD ')) {
      cur.head = line.slice('HEAD '.length)
    } else if (cur !== null && line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '')
    } else if (cur !== null && line === 'detached') {
      cur.detached = true
    } else if (cur !== null && line === 'bare') {
      cur.bare = true
    } else if (cur !== null && (line === 'locked' || line.startsWith('locked '))) {
      cur.locked = true
      cur.lockReason = line.slice('locked '.length) || null
    }
  }
  flush()
  return out
}

/** Whether git's stderr holds a line that starts with `error:` or `fatal:`. */
function hasErrorLine(stderr: string): boolean {
  return stderr.split('\n').some((line) => line.startsWith('error:') || line.startsWith('fatal:'))
}

/**
 * Merge base of two revs, or null when the two histories are unrelated
 * (exit 1). A rev that does not resolve exits 128 and throws.
 *
 * Exit 1 with a line on stderr that starts with `error:` or `fatal:` throws
 * rather than reading as "unrelated": some git versions also exit 1 when they
 * cannot read a commit. `LC_ALL=C` keeps those two words in English.
 */
export function mergeBase(a: string, b: string): GitVerb<string | null> {
  return {
    argv: ['merge-base', positional('mergeBase', 'a', a), positional('mergeBase', 'b', b)],
    env: C_LOCALE,
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0 && hasErrorLine(r.stderr)) throw new CommandFailed(ranArgv, r)
      return trimmedOrNull(r)
    },
  }
}

/**
 * Keeps a signature check out of `log`'s stdout: under `log.showSignature`
 * git prints gpg's or ssh's words before each signed commit's own output,
 * also with a `--format`.
 */
const NO_SHOW_SIGNATURE = '--no-show-signature'

/**
 * Subject line of a ref's HEAD commit
 * (`log --no-show-signature -1 --format=%s`), or null.
 *
 * `absent: [128]`, which git also uses for a broken repository — the same
 * overload as {@link showAtRev}. A caller that must tell an empty history from
 * a broken one probes {@link resolveRef} with `HEAD` first.
 */
export function logSubject(ref: string): GitVerb<string | null> {
  return {
    // `--` so a ref that is also a path name is read as the ref.
    argv: [
      'log',
      NO_SHOW_SIGNATURE,
      '-1',
      '--format=%s',
      positional('logSubject', 'ref', ref),
      '--',
    ],
    absent: [128],
    parse(r) {
      if (r.exitCode !== 0) return null
      // Only trailing newlines: a subject's own leading whitespace is content.
      const out = r.stdout.replace(/\n+$/, '')
      return out === '' ? null : out
    },
  }
}

/** Which config file a `config` verb reads or writes. */
export type ConfigScope = 'local' | 'global' | 'system'

/** Options for {@link configGet}, {@link configGetAll} and {@link configGetBool}. */
export interface ConfigGetOptions {
  /**
   * Read one file only. Omitted means every file git reads, the last value
   * winning. `local` outside a repository exits 128 and throws.
   */
  scope?: ConfigScope | undefined
}

/** The `config` read argv: the scope flag when one is given, the flags, the checked key. */
function configRead(flags: string[], key: string, opts: ConfigGetOptions): string[] {
  const argv = ['config']
  if (opts.scope !== undefined) argv.push(`--${opts.scope}`)
  argv.push(...flags, key)
  return argv
}

/** `git config --get <key>`, or null when unset (exit 1). */
export function configGet(key: string, opts: ConfigGetOptions = {}): GitVerb<string | null> {
  return {
    argv: configRead(['--get'], configKey('configGet', key), opts),
    absent: [1],
    parse: trimmedOrNull,
  }
}

/**
 * Every value of a multi-valued key (`git config --get-all -z <key>`), in the
 * order git reads them. `[]` when the key is unset (exit 1).
 *
 * `-z` ends each value with NUL, so a value holding a newline stays whole and
 * an empty value is kept as `""`. Values are verbatim, not trimmed.
 */
export function configGetAll(key: string, opts: ConfigGetOptions = {}): GitVerb<string[]> {
  return {
    argv: configRead(['--get-all', '-z'], configKey('configGetAll', key), opts),
    absent: [1],
    parse(r) {
      if (r.exitCode !== 0) return []
      // Each value ends with NUL, so the last field is always the empty tail.
      return r.stdout.split('\x00').slice(0, -1)
    },
  }
}

/**
 * A key read as a boolean (`git config --type=bool --get <key>`), or null when
 * unset (exit 1).
 *
 * git does the reading: `yes`, `on`, `1` and a bare key are `true`. A value
 * git cannot read as a boolean exits 128 and throws.
 */
export function configGetBool(key: string, opts: ConfigGetOptions = {}): GitVerb<boolean | null> {
  return {
    argv: configRead(['--type=bool', '--get'], configKey('configGetBool', key), opts),
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0) return null
      const out = r.stdout.trim()
      if (out === 'true') return true
      if (out === 'false') return false
      throw new CommandFailed(ranArgv, r)
    },
  }
}

/**
 * True iff `rev` resolves to an object (`cat-file -e`).
 *
 * A predicate, so both of git's "no" codes are absence: 1 for a well-formed
 * name with no object behind it, 128 for a name it cannot even parse.
 *
 * That is right for a predicate, and it is why this verb cannot check that a
 * repository is readable. `false` here does not mean "no history": measured
 * against real stores, `cat-file -e HEAD` exits 128 on an empty repository, 1
 * on a dangling HEAD ref, and 128 again with the object directory removed — so
 * `objectExists("HEAD")` answers `false` for all three and folds a corrupt
 * store into "nothing here yet". Ask "does this repo have history?" with
 * `hasHistory()` ({@link resolveRef} on `HEAD`), which is `false` only for the
 * unborn case and throws when the store is unreadable.
 */
export function objectExists(rev: string): GitVerb<boolean> {
  return {
    argv: ['cat-file', '-e', positional('objectExists', 'rev', rev)],
    absent: [1, 128],
    parse: (r) => r.exitCode === 0,
  }
}

/** Options for {@link lsRemote}. */
export interface LsRemoteOptions {
  /** `--heads` — branches only. */
  heads?: boolean | undefined
  /** `--tags` — tags only. Set with `heads` to ask for both. */
  tags?: boolean | undefined
}

/**
 * `ls-remote` rows for a remote (optionally pattern- and kind-filtered).
 *
 * `absent: []` — a remote with no matching refs answers with exit 0 and no
 * output, so `[]` means "no refs". An unreachable remote exits 128 and throws.
 */
export function lsRemote(
  remote: string,
  pattern?: string | undefined,
  opts: LsRemoteOptions = {},
): GitVerb<RemoteRef[]> {
  const argv = ['ls-remote']
  if (opts.heads) argv.push('--heads')
  if (opts.tags) argv.push('--tags')
  argv.push(positional('lsRemote', 'remote', remote))
  if (pattern !== undefined) argv.push(positional('lsRemote', 'pattern', pattern))
  return {
    argv,
    absent: NONE,
    // Same sha-TAB-ref rows `for-each-ref` prints, so the same parser.
    parse: (r) => parseRefRows(splitLines(r.stdout)),
  }
}

/**
 * The subset of `relPaths` that .gitignore rules ignore
 * (`check-ignore --stdin -z`, NUL-delimited through the seam's `input`).
 *
 * `absent: [1]` — "none of these paths are ignored". Outside a repository git
 * exits 128 and this throws, so a caller cannot mistake "could not ask" for
 * "nothing is ignored".
 *
 * A fail-closed caller, such as a check deciding whether a path may be read
 * or published, must use `git.try.checkIgnore` with an explicit `!ok` branch
 * that refuses. It must neither let the thrown failure escape nor read it as
 * "not ignored":
 *
 * ```ts
 * const got = git.try.checkIgnore(paths);
 * if (!got.ok) return denyEverything(got.error); // could not ask ⇒ refuse
 * ```
 */
export function checkIgnore(relPaths: string[]): GitVerb<Set<string>> {
  return {
    argv: ['check-ignore', '--stdin', '-z'],
    input: relPaths.join('\x00') + '\x00',
    absent: [1],
    parse: (r) => new Set(r.stdout.split('\x00').filter((c) => c !== '')),
  }
}

/** One ignore rule that matched a path, as `git check-ignore -v` reports it. */
export interface IgnoreMatch {
  /** The path asked about, as given. */
  path: string
  /** The file holding the rule (a `.gitignore`, `.git/info/exclude`, or the global excludes file). */
  source: string
  /** 1-based line of the rule in `source`. */
  line: number
  /** The pattern as written; a leading `!` marks a negation, which un-ignores the path. */
  pattern: string
}

/**
 * The rule that decides each of `relPaths`, from `git check-ignore -v --stdin -z`. Paths no rule
 * mentions are omitted, and exit 1 (nothing matched) is an empty list. A negated pattern (`!x`)
 * is reported too: the path is then NOT ignored, so check `pattern` before treating a match as
 * "ignored". Like {@link checkIgnore} it throws outside a repository.
 */
export function checkIgnoreVerbose(relPaths: string[]): GitVerb<IgnoreMatch[]> {
  return {
    argv: ['check-ignore', '-v', '--stdin', '-z'],
    input: relPaths.join('\x00') + '\x00',
    absent: [1],
    parse: (r, ranArgv) => {
      // -z output is four NUL-terminated fields per match: source, line, pattern, path.
      const f = r.stdout.split('\x00')
      const out: IgnoreMatch[] = []
      for (let i = 0; i + 3 < f.length; i += 4) {
        // A line that is not a number is output this verb cannot read.
        if (!DIGITS.test(f[i + 1]!)) throw new CommandFailed(ranArgv, r)
        out.push({ source: f[i]!, line: Number(f[i + 1]), pattern: f[i + 2]!, path: f[i + 3]! })
      }
      return out
    },
  }
}

/** One attribute of one path, as `git check-attr` reports it. */
export interface AttrValue {
  /** The path asked about, as given. */
  path: string
  /** The attribute's name. */
  attr: string
  /** `set`, `unset`, `unspecified`, or the value after `=` as written. */
  value: string
}

/**
 * Each of `attrs` for each of `relPaths`, from `git check-attr --stdin -z`. Paths go on stdin, so
 * a name that holds a newline or starts with `-` is read as written, and every path gets a row
 * per attribute, `unspecified` where nothing sets it. An attribute name that starts with `-` is
 * refused ({@link positional}). Throws outside a repository.
 */
export function checkAttr(attrs: string[], relPaths: string[]): GitVerb<AttrValue[]> {
  return {
    // With `--stdin` there is no `--` to fence a name off, so `--all` or `--source=<rev>` given as
    // an attribute would be read as an option.
    argv: ['check-attr', '--stdin', '-z', ...attrs.map((a) => positional('checkAttr', 'attr', a))],
    input: relPaths.join('\x00') + '\x00',
    absent: NONE,
    parse: (r) => {
      // -z output is three NUL-terminated fields per row: path, attribute, value.
      const f = r.stdout.split('\x00')
      const out: AttrValue[] = []
      for (let i = 0; i + 2 < f.length; i += 3) {
        out.push({ path: f[i]!, attr: f[i + 1]!, value: f[i + 2]! })
      }
      return out
    },
  }
}

/** Options for {@link lsFiles}. */
export interface LsFilesOptions {
  /** `--cached` — files in the index. */
  cached?: boolean | undefined
  /** `--others` — files git is not tracking. */
  others?: boolean | undefined
  /** `--exclude-standard` — apply .gitignore and friends. */
  excludeStandard?: boolean | undefined
  /** `--directory` — list a wholly untracked directory once, as `dir/`. */
  directory?: boolean | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
  /**
   * `--with-tree=<tree-ish>`: also list the paths that exist in this tree,
   * as if they were in the index. A path removed from the index but still in
   * HEAD is then listed with `withTree: 'HEAD'`.
   */
  withTree?: string | undefined
}

/**
 * Tracked and/or untracked file paths (`git ls-files -z`).
 *
 * `absent: []` — no matching files is exit 0 with empty stdout, so `[]` means
 * "none". Outside a repository git exits 128 and this throws: a check that
 * cannot read the index has not "found zero files to check".
 *
 * Note the difference from {@link topLevel}, which such checks often call on
 * the line before: `topLevel()` returns null outside a repository and this verb
 * throws there. Both are correct — "not a repository" answers "where is the
 * root?" but not "which files are here?" — but a reader who assumes the two
 * behave alike writes `if (!git.topLevel()) return; git.lsFiles()` and is not
 * protected. Only a `try` / catch is.
 */
export function lsFiles(opts: LsFilesOptions = {}): GitVerb<string[]> {
  const argv = ['ls-files', '-z']
  if (opts.withTree !== undefined) {
    argv.push(`--with-tree=${positional('lsFiles', 'withTree', opts.withTree)}`)
  }
  if (opts.cached) argv.push('--cached')
  if (opts.others) argv.push('--others')
  if (opts.excludeStandard) argv.push('--exclude-standard')
  if (opts.directory) argv.push('--directory')
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return { argv, absent: NONE, parse: nulFields }
}

/** One row of `git ls-files -v`. */
export interface TaggedFile {
  /**
   * The status tag, verbatim: `H` for an ordinary tracked file, `S` for
   * skip-worktree, and a lowercase letter for assume-unchanged.
   */
  tag: string
  path: string
}

/**
 * Tracked files with their status tag (`git ls-files -v -z`).
 *
 * The tag is the only place git shows the skip-worktree and assume-unchanged
 * flags; `status` hides edits to flagged files. Throws outside a repository,
 * as {@link lsFiles} does.
 */
export function lsFilesTagged(): GitVerb<TaggedFile[]> {
  return {
    argv: ['ls-files', '-v', '-z'],
    absent: NONE,
    parse(r) {
      const rows: TaggedFile[] = []
      for (const chunk of r.stdout.split('\x00')) {
        if (chunk.length < 3 || chunk[1] !== ' ') continue
        rows.push({ tag: chunk[0]!, path: chunk.slice(2) })
      }
      return rows
    },
  }
}

/** One submodule the index records: a gitlink entry (`ls-files --stage`, mode `160000`). */
export interface IndexSubmodule {
  /** The submodule's path from the client's cwd, `/`-separated. */
  path: string
  /** The commit the index records for it, which need not be the one checked out. */
  commit: string
}

/** `<mode> <sha> <stage>\t<path>` */
const STAGE_ROW = /^(\d+) ([0-9a-f]+) ([0123])\t(.*)$/s

/**
 * The submodules this repository's index records (`git ls-files --stage -z`,
 * the mode `160000` gitlink entries), in index order.
 *
 * It reads the index, not `.gitmodules`, so it lists what a checkout holds:
 * a submodule added but not committed is here, one only named in
 * `.gitmodules` is not. It says nothing of whether a submodule is checked
 * out: its directory holds a `.git` when it is. Nested submodules belong to
 * the submodule's own index; ask a client at that path. A path in conflict
 * appears once, with the commit of its lowest stage. As `ls-files` does, it
 * lists only what is at or below the client's cwd, so ask a client at
 * {@link topLevel} for all of them.
 *
 * `absent: []` — a repository with no submodules is exit 0 and no gitlinks,
 * so `[]` means "none". Outside a repository git exits 128 and this throws.
 */
export function submodules(): GitVerb<IndexSubmodule[]> {
  return {
    argv: ['ls-files', '--stage', '-z'],
    absent: NONE,
    parse(r) {
      const rows: IndexSubmodule[] = []
      const seen = new Set<string>()
      for (const chunk of r.stdout.split('\x00')) {
        const m = STAGE_ROW.exec(chunk)
        if (m === null || m[1] !== '160000' || seen.has(m[4]!)) continue
        seen.add(m[4]!)
        rows.push({ path: m[4]!, commit: m[2]! })
      }
      return rows
    },
  }
}

/** Options for {@link forEachRef}. */
export interface ForEachRefOptions {
  /** `--format=` value; defaults to `%(objectname)%09%(refname)`. */
  format?: string | undefined
  /** `--sort=` key, e.g. `-committerdate`. */
  sort?: string | undefined
  /**
   * `--count=` cap: at most this many rows. git reads `--count=0` as no limit,
   * so 0 throws a `TypeError`, as does any value that is not a positive
   * integer.
   */
  count?: number | undefined
  /** `--contains=` commit: only refs whose history includes it. */
  contains?: string | undefined
}

/** The `forEachRef` format {@link refs} parses: sha, TAB, full refname. */
export const REF_FORMAT = '%(objectname)%09%(refname)'

/**
 * `git for-each-ref` rows, one per line, verbatim.
 *
 * `absent: []` — a pattern matching nothing is exit 0 with empty stdout, so
 * `[]` means "no such refs". Outside a repository, and for an unknown format
 * or sort field, git exits 128 and this throws.
 *
 * Lines rather than parsed rows because the format is the caller's: the
 * default gives sha-TAB-refname, which {@link parseRefRows} splits.
 */
export function forEachRef(
  pattern: string | string[],
  opts: ForEachRefOptions = {},
): GitVerb<string[]> {
  const argv = ['for-each-ref', `--format=${opts.format ?? REF_FORMAT}`]
  if (opts.sort !== undefined) argv.push(`--sort=${opts.sort}`)
  if (opts.count !== undefined) argv.push(countArg('forEachRef', 'count', 'count', opts.count, 1))
  if (opts.contains !== undefined) argv.push(`--contains=${opts.contains}`)
  for (const p of typeof pattern === 'string' ? [pattern] : pattern) {
    argv.push(positional('forEachRef', 'pattern', p))
  }
  return { argv, absent: NONE, parse: lines }
}

/**
 * {@link forEachRef} rows in the default format, split into `{ sha, ref }`.
 *
 * Split at the first tab: a refname cannot contain one, but a caller-chosen
 * format could, and splitting on every tab would silently truncate.
 */
export function parseRefRows(rows: string[]): RemoteRef[] {
  const out: RemoteRef[] = []
  for (const row of rows) {
    const tab = row.indexOf('\t')
    if (tab <= 0) continue
    out.push({ sha: row.slice(0, tab), ref: row.slice(tab + 1) })
  }
  return out
}

/** Options for {@link diffNameOnly}. */
export interface DiffNameOnlyOptions {
  /** `--cached` — diff the index against HEAD rather than the worktree. */
  cached?: boolean | undefined
  /** `--diff-filter=` selector, e.g. `ACMR`. */
  diffFilter?: string | undefined
  /**
   * `--no-renames`: a renamed file lists both its old and its new path.
   * Without it, rename detection is pinned on (`--find-renames`), so a rename
   * lists only the new path, whatever `diff.renames` says.
   */
  noRenames?: boolean | undefined
  /** `--find-renames=<n>%`, as in {@link DiffNameStatusOptions.renameThreshold}. */
  renameThreshold?: number | undefined
  /**
   * The diff range, as argv tokens rather than one string: the two-dot form is
   * two tokens (`[base, "HEAD"]`) and the three-dot form is one
   * (`["base...HEAD"]`), and callers need both spellings. Named `rangeArgs` to
   * keep `range` meaning a single token everywhere else.
   */
  rangeArgs?: string[] | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * Changed paths (`git diff --name-only -z`). Rename detection is pinned, as
 * in {@link diffNameStatus}.
 *
 * `absent: []` — no changes is exit 0 with empty stdout, because this verb
 * never passes `--exit-code`. Outside a repository `git diff` exits **129**
 * (a usage error, not the 128 most git commands give); undeclared either way,
 * so it throws.
 */
export function diffNameOnly(opts: DiffNameOnlyOptions = {}): GitVerb<string[]> {
  const argv = ['diff', '--name-only', '-z']
  if (opts.cached) argv.push('--cached')
  if (opts.diffFilter !== undefined) argv.push(`--diff-filter=${opts.diffFilter}`)
  argv.push(renameArgs('diffNameOnly', opts))
  const range = (opts.rangeArgs ?? []).map((t) => positional('diffNameOnly', 'rangeArgs', t))
  pushRevsAndPaths(argv, range, opts.paths)
  return { argv, absent: NONE, parse: nulFields }
}

/** Options for {@link diffStat}. */
export interface DiffStatOptions {
  /** The diff range as argv tokens, as in {@link DiffNameOnlyOptions.rangeArgs}. */
  rangeArgs?: string[] | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * The per-file change summary (`git diff --stat`), as raw stdout; empty when
 * nothing changed. A rev that does not resolve throws.
 */
export function diffStat(opts: DiffStatOptions = {}): GitVerb<string> {
  const argv = ['diff', '--stat']
  const range = (opts.rangeArgs ?? []).map((t) => positional('diffStat', 'rangeArgs', t))
  pushRevsAndPaths(argv, range, opts.paths)
  return { argv, absent: NONE, parse: (r) => r.stdout }
}

/** Result of {@link diffCheck}. */
export interface DiffCheckResult {
  /** True when the diff has no whitespace errors or conflict markers. */
  ok: boolean
  /** git's report of the offending lines; empty when `ok`. */
  output: string
}

/** Options for {@link diffCheck}. */
export interface DiffCheckOptions {
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * `git diff --check`: whitespace errors and leftover conflict markers in the
 * unstaged changes. `absent: [1, 2]` — git signals findings through its exit
 * code (2 on current git), so they are an answer, not a failure.
 */
export function diffCheck(opts: DiffCheckOptions = {}): GitVerb<DiffCheckResult> {
  const argv = ['diff', '--check']
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return {
    argv,
    absent: [1, 2],
    parse: (r) => ({ ok: r.exitCode === 0, output: r.stdout }),
  }
}

/**
 * True iff the index differs from HEAD
 * (`git diff --no-relative --cached --quiet`): is there anything staged to
 * commit? `--no-relative` keeps a change staged outside the cwd counted,
 * whatever `diff.relative` says.
 *
 * A boolean carried by the exit code. `absent: [1]` — measured: nothing staged
 * → 0 (`false`); something staged → 1 (`true`). Anything else throws. Outside
 * a repository `git diff` exits 129, so a non-repository is a failure, not
 * "nothing staged".
 *
 * On an unborn HEAD (no commits yet) git compares the index against the empty
 * tree: an empty index is `false`, and any staged file is `true`. It does not
 * throw.
 */
export function hasStagedChanges(opts: HasStagedChangesOptions = {}): GitVerb<boolean> {
  const argv = ['diff', '--no-relative', '--cached', '--quiet']
  if (opts.allSubmodules) argv.push('--ignore-submodules=none')
  if (opts.intentToAdd) argv.push('--ita-visible-in-index')
  return { argv, absent: [1], parse: (r) => r.exitCode === 1 }
}

/** Options for {@link hasStagedChanges}. */
export interface HasStagedChangesOptions {
  /**
   * `--ignore-submodules=none`: a staged submodule commit counts even when
   * `submodule.<name>.ignore` or `diff.ignoreSubmodules` says `all`.
   */
  allSubmodules?: boolean | undefined
  /**
   * `--ita-visible-in-index`: an intent-to-add entry (`add -N`) counts, which
   * `diff --cached` otherwise leaves out.
   */
  intentToAdd?: boolean | undefined
}

/** Options for {@link diffNameStatus}. */
export interface DiffNameStatusOptions {
  /** `--cached` — diff the index against HEAD rather than the worktree. */
  cached?: boolean | undefined
  /** The diff range as a single token, e.g. `origin/main..HEAD`. */
  range?: string | undefined
  /**
   * `--no-renames` — report a rename as a delete plus an add. Without it,
   * rename detection is pinned on (`--find-renames`), so `diff.renames` in
   * the user's config (`false`, or `copies`) cannot change the records.
   */
  noRenames?: boolean | undefined
  /**
   * The rename similarity threshold, a percentage from 0 to 100:
   * `--find-renames=<n>%`. git's default is 50. Not with `noRenames`.
   */
  renameThreshold?: number | undefined
  /** `--ignore-submodules=<when>`. See {@link IgnoreSubmodules}. */
  ignoreSubmodules?: IgnoreSubmodules | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * Which submodule changes a diff leaves out (`--ignore-submodules=<when>`):
 * `'none'` reports every change, `'untracked'` leaves out a submodule whose
 * only change is untracked files, `'dirty'` also one whose work tree is
 * modified, and `'all'` every submodule change, a moved commit included.
 * Without it, each submodule's `diff.ignoreSubmodules` or `submodule.<name>.ignore`
 * config decides.
 */
export type IgnoreSubmodules = 'none' | 'untracked' | 'dirty' | 'all'

const IGNORE_SUBMODULES: ReadonlySet<string> = new Set(['none', 'untracked', 'dirty', 'all'])

/**
 * The rename flags shared by the name-only and name-status diffs: `--no-renames`,
 * or rename detection pinned on, with the threshold when one is given.
 */
function renameArgs(
  verb: string,
  opts: { noRenames?: boolean | undefined; renameThreshold?: number | undefined },
): string {
  const threshold = opts.renameThreshold
  if (threshold !== undefined) {
    if (opts.noRenames) {
      throw new TypeError(`typed-git: ${verb}: renameThreshold and noRenames cannot both be set`)
    }
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100) {
      throw new RangeError(
        `typed-git: ${verb}: renameThreshold must be an integer from 0 to 100 (got ${threshold})`,
      )
    }
    return `--find-renames=${threshold}%`
  }
  return opts.noRenames ? '--no-renames' : '--find-renames'
}

function ignoreSubmodulesArg(verb: string, when: IgnoreSubmodules | undefined): string[] {
  if (when === undefined) return []
  if (!IGNORE_SUBMODULES.has(when)) {
    throw new TypeError(
      `typed-git: ${verb}: ignoreSubmodules must be none, untracked, dirty or all (got ${JSON.stringify(when)})`,
    )
  }
  return [`--ignore-submodules=${when}`]
}

/**
 * Changed paths with their status
 * (`git diff --no-color --no-relative --name-status -z`).
 *
 * `--no-relative` is always passed, so with a cwd below the repository root
 * the paths are still relative to the root and changes outside the cwd are
 * still listed, whatever `diff.relative` says. `--no-color` is passed as a
 * guard: git does not colour this output. Rename detection is pinned: always
 * `--find-renames` or `--no-renames`, never the user's `diff.renames`. The range is followed by `--`, so
 * git never reads it as a path: a range that names a file but no revision
 * throws, and a branch that shares its name with a file works.
 *
 * `absent: []` — no changes is exit 0 with empty stdout, including before the
 * first commit, where `--cached` diffs against the empty tree. Outside a
 * repository `git diff` exits 129 and this throws.
 *
 * See {@link DiffEntry} for what a rename record costs a naive parser.
 */
export function diffNameStatus(opts: DiffNameStatusOptions = {}): GitVerb<DiffEntry[]> {
  const argv = ['diff', '--no-color', '--no-relative', '--name-status', '-z']
  if (opts.cached) argv.push('--cached')
  argv.push(renameArgs('diffNameStatus', opts))
  argv.push(...ignoreSubmodulesArg('diffNameStatus', opts.ignoreSubmodules))
  const range = optionalPositional('diffNameStatus', 'range', opts.range)
  pushRevAndPaths(argv, range, opts.paths)
  return { argv, absent: NONE, parse: nameStatusEntries }
}

/**
 * Which commits a history verb walks: the revision part of {@link LogOptions},
 * shared with `revListCount`. The tokens go before one `--`, so a branch
 * named like a folder is read as the branch.
 */
export interface RevSelection {
  /** A single starting rev. */
  rev?: string | undefined
  /** A range expression as one token, e.g. `origin/main..HEAD`. */
  range?: string | undefined
  /**
   * Sets of refs to walk from, after `rev` and `range` and before `--not`:
   * `{ branches: true }` is `--branches`, every local branch. With only
   * these, `log` starts from them rather than HEAD.
   */
  refSets?: RefSets | undefined
  /** Revs to exclude, emitted after `--not` (so after the positive revs). */
  notRefs?: string[] | undefined
  /**
   * Sets of refs to exclude, emitted after the same `--not` as `notRefs`:
   * `{ remotes: true }` is `--not --remotes`, the commits no remote-tracking
   * ref contains.
   */
  notRefSets?: RefSets | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/** Options for {@link log}. */
export interface LogOptions extends RevSelection {
  /**
   * The `--format=` value, caller-chosen and passed through verbatim.
   *
   * git reads a placeholder string as `tformat:`, which terminates each
   * record with a newline; pass `"format:%H…"` explicitly for the older
   * separator semantics, which a caller framing its own records with `%x1e`
   * usually wants.
   */
  format?: string | undefined
  /** `--max-count=`. Not a non-negative integer throws a `TypeError`. */
  maxCount?: number | undefined
  /** `--no-merges`. */
  noMerges?: boolean | undefined
  /** `--reverse` — oldest first. */
  reverse?: boolean | undefined
  /** `--no-renames` — no rename detection in `nameStatus` / `numstat` output. */
  noRenames?: boolean | undefined
  /** `--name-status` — append each commit's changed paths and statuses. */
  nameStatus?: boolean | undefined
  /** `--numstat` — append each commit's per-file added/deleted line counts. */
  numstat?: boolean | undefined
  /**
   * `--relative` — report paths relative to the client's cwd, and leave out
   * changes outside it. The user's `diff.relative=true` does the same for
   * `nameStatus` and `numstat`.
   */
  relative?: boolean | undefined
  /**
   * `--patch`: each commit's diff after its header, in the same plain form as
   * {@link diffText}: the flags it pins (`--no-color`, `--no-ext-diff`,
   * `--no-textconv`, `--src-prefix=a/`, `--dst-prefix=b/`, `--no-relative`
   * unless `relative`, `--submodule=short`, `--inter-hunk-context=0`,
   * `--unified=<context>`) are passed and `GIT_DIFF_OPTS` is removed, so
   * `diff.noprefix` or `diff.mnemonicPrefix` cannot change the paths. A merge
   * commit shows no patch, as in `git log -p`.
   */
  patch?: boolean | undefined
  /** Lines of context around each change with `patch`; 3 when omitted. */
  context?: number | undefined
}

/**
 * git's ref-set selectors. `true` selects every ref of the kind; a string is
 * a pattern, which git matches under `refs/remotes/`, `refs/heads/` or
 * `refs/tags/` and, when it has no `?`, `*` or `[`, treats as a prefix (`/*`
 * appended).
 */
export interface RefSets {
  /** `--remotes[=<pattern>]` — remote-tracking refs. */
  remotes?: boolean | string | undefined
  /** `--branches[=<pattern>]` — local branches. */
  branches?: boolean | string | undefined
  /** `--tags[=<pattern>]`. */
  tags?: boolean | string | undefined
  /** `--glob=<pattern>` for each entry — refs under `refs/` matching it. */
  glob?: string[] | undefined
}

/**
 * The selector tokens for `sets`. Each pattern is part of its `--flag=` token,
 * so it cannot be read as an option; an empty one is refused instead, since it
 * names no ref set.
 */
function refSetArgs(verb: string, param: string, sets: RefSets): string[] {
  const pattern = (key: string, value: string): string => {
    if (value === '') throw new TypeError(`typed-git: ${verb}: ${param}.${key} is empty`)
    return value
  }
  const argv: string[] = []
  for (const key of ['remotes', 'branches', 'tags'] as const) {
    const value = sets[key]
    if (value === true) argv.push(`--${key}`)
    else if (typeof value === 'string') argv.push(`--${key}=${pattern(key, value)}`)
  }
  for (const glob of sets.glob ?? []) argv.push(`--glob=${pattern('glob', glob)}`)
  return argv
}

/**
 * The revision tokens of a {@link LogOptions}: `rev`, `range`, the positive
 * `refSets`, then one `--not` and the exclusions. `--not` negates every rev after it, so the
 * positive revs precede it, and a second `--not` would flip the rest back,
 * so `notRefs` and `notRefSets` share one. Shared by `log` and
 * `revListCount`.
 */
function logRevs(verb: string, opts: RevSelection): string[] {
  const revs: string[] = []
  if (opts.rev !== undefined) revs.push(positional(verb, 'rev', opts.rev))
  if (opts.range !== undefined) revs.push(positional(verb, 'range', opts.range))
  revs.push(...refSetArgs(verb, 'refSets', opts.refSets ?? {}))
  const excluded = [
    ...(opts.notRefs ?? []).map((ref) => positional(verb, 'notRefs', ref)),
    ...refSetArgs(verb, 'notRefSets', opts.notRefSets ?? {}),
  ]
  if (excluded.length > 0) revs.push('--not', ...excluded)
  return revs
}

/**
 * `git log`, as raw stdout.
 *
 * Callers choose their own `--format`, and several frame their own records
 * with `%x1e` / `%x1f` separators or interleave `--name-status` blocks — so
 * the library returns the bytes and does not split them. A caller that wants
 * lines uses the client's `logLines`.
 *
 * `absent: []`, deliberately. An empty repository exits 128 — the same code a
 * corrupt one gives, and the same code as a rev that does not resolve — so
 * declaring 128 absent would hand back `""` for a broken store. A caller that
 * must tolerate an empty history probes `hasHistory()` first (not
 * `objectExists("HEAD")` — see {@link objectExists}), or uses `git.try.log()`.
 *
 * {@link logSubject} is the fixed-format convenience for the one question that
 * needs no format.
 *
 * `--no-show-signature` is always passed, so `log.showSignature` adds nothing
 * to the text.
 */
export function log(opts: LogOptions = {}): GitVerb<string> {
  const argv = ['log', NO_SHOW_SIGNATURE]
  if (opts.format !== undefined) argv.push(`--format=${opts.format}`)
  if (opts.maxCount !== undefined) argv.push(maxCountArg('log', opts.maxCount))
  if (opts.noMerges) argv.push('--no-merges')
  if (opts.reverse) argv.push('--reverse')
  if (opts.noRenames) argv.push('--no-renames')
  if (opts.nameStatus) argv.push('--name-status')
  if (opts.numstat) argv.push('--numstat')
  if (opts.relative) argv.push('--relative')
  if (opts.patch) {
    const pinned = opts.relative ? PLAIN_PATCH.filter((f) => f !== '--no-relative') : PLAIN_PATCH
    argv.push('--patch', ...pinned, unifiedArg('log', opts.context))
  } else if (opts.context !== undefined) {
    throw new TypeError('typed-git: log: context needs patch')
  }
  pushRevsAndPaths(argv, logRevs('log', opts), opts.paths)
  // Verbatim, trailing newline included: the caller's format decides where a
  // record ends, and trimming would eat the terminator it relies on.
  const verb: GitVerb<string> = { argv, absent: NONE, parse: (r) => r.stdout }
  if (opts.patch) verb.env = PLAIN_PATCH_ENV
  return verb
}

/** One row of `git ls-tree`. */
export interface TreeEntry {
  /** The six-digit mode, verbatim: `100644`, `100755`, `040000`, `160000`. */
  mode: string
  type: 'blob' | 'tree' | 'commit'
  sha: string
  /**
   * Blob size in bytes — set only under `long`, and only for a blob. `--long`
   * prints `-` for a tree or submodule, which reads back as `null` rather than
   * a fabricated zero.
   */
  sizeBytes: number | null
  /**
   * The path, `/`-separated. It is from the client's cwd, as `ls-tree` prints
   * it, which is the tree's root for a client at the top of a checkout or in
   * a bare store.
   */
  path: string
}

/** Options for {@link lsTree}. */
export interface LsTreeOptions {
  /** `-r` — descend into subtrees, so only blobs come back. */
  recursive?: boolean | undefined
  /** `--long` — include each blob's size. */
  long?: boolean | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * The entries of a tree at a rev (`git ls-tree -z`). From a subdirectory of a
 * checkout git lists that folder of the tree, not the root.
 *
 * `absent: []` — a pathspec matching nothing is exit 0 with empty stdout, so
 * `[]` means "no such entries"; a rev that does not resolve exits 128 and
 * throws, so an unreadable rev cannot read as "the tree is empty".
 */
export function lsTree(rev: string, opts: LsTreeOptions = {}): GitVerb<TreeEntry[]> {
  const argv = ['ls-tree', '-z']
  if (opts.recursive) argv.push('-r')
  if (opts.long) argv.push('--long')
  argv.push(positional('lsTree', 'rev', rev))
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return {
    argv,
    absent: NONE,
    parse(r) {
      const out: TreeEntry[] = []
      for (const record of nulFields(r)) {
        // `<mode> <type> <sha>[ <size>]\t<path>` — the TAB is the only
        // separator that cannot appear in the metadata half, and a path may
        // contain spaces, so split there first and never on whitespace alone.
        const tab = record.indexOf('\t')
        if (tab < 0) continue
        const meta = record
          .slice(0, tab)
          .split(/\s+/)
          .filter((f) => f !== '')
        const [mode, type, sha, size] = meta
        if (mode === undefined || type === undefined || sha === undefined) continue
        out.push({
          mode,
          type: type as TreeEntry['type'],
          sha,
          // `--long` writes `-` where a size makes no sense (tree, submodule).
          sizeBytes: size === undefined || size === '-' ? null : Number(size),
          path: record.slice(tab + 1),
        })
      }
      return out
    },
  }
}

/** Options for {@link diffTree}. */
export interface DiffTreeOptions {
  /**
   * `--root` — report a root commit's contents as adds rather than nothing.
   *
   * Without it `diff-tree` on the first commit exits 0 with empty output,
   * because a root commit has no parent to diff against. A caller walking a
   * whole history and not passing this silently loses the first commit.
   */
  root?: boolean | undefined
  /** `--no-renames` — report a rename as a delete plus an add. */
  noRenames?: boolean | undefined
  /**
   * `-M` — detect renames. Plumbing `diff-tree` does not read `diff.renames`,
   * so without it a move is a delete plus an add. Read by `diffTree` only;
   * `diffTreeNumstat` ignores it.
   */
  findRenames?: boolean | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/** Options for {@link diffText}. */
export interface DiffTextOptions {
  /** `--cached` — diff the index against `rev` (or HEAD) rather than the worktree. */
  staged?: boolean | undefined
  /**
   * `--binary`: write a binary file's change as a `GIT binary patch` that
   * `git apply` can replay, instead of the one line `Binary files … differ`.
   * The patch is ASCII (base85), so the decode to a string keeps it intact.
   */
  binary?: boolean | undefined
  /**
   * `--unified=<n>`: lines of context around each change. Default 3, whatever
   * `diff.context` or `GIT_DIFF_OPTS` says; 0 gives a patch of the changed
   * lines alone (`--inter-hunk-context=0` keeps `diff.interHunkContext` from
   * merging nearby hunks with the lines between them). A non-negative
   * integer, else the verb throws a `TypeError`.
   */
  context?: number | undefined
  /**
   * `-M`: detect renames, whatever `diff.renames` says, so a moved file reads
   * as one `rename from`/`rename to` patch and not as a delete plus an add.
   * It also overrides `diff.renames=copies`, under which a new file that
   * copies a changed one reads as `copy from`/`copy to`: with `-M` it is a
   * plain add. Off by default: without it `diff.renames` applies (git's own
   * default is on). `diff.renameLimit` still applies: past it git stops
   * looking for renames and only warns on stderr.
   */
  findRenames?: boolean | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/** Options for {@link diffAddedFile}. */
export interface DiffAddedFileOptions {
  /**
   * `--unified=<n>`, checked as {@link DiffTextOptions.context}. It does not
   * change the text: a diff from `/dev/null` is one all-added hunk with no
   * context lines, whatever the number. It is accepted so a caller can pass
   * the same options to both verbs.
   */
  context?: number | undefined
}

/**
 * The unified diff text (`git diff --no-color --no-ext-diff --no-textconv
 * --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short
 * --inter-hunk-context=0 --unified=<context> [--cached] [--binary] [-M] [rev]
 * [--] [paths]`, with `GIT_DIFF_OPTS` removed from git's environment), for the same rev
 * and staged shape {@link diffNameStatus} lists paths for. `--` is passed
 * once, when there is a rev or a path. Empty when nothing differs.
 * {@link diffNameOnly} selects the same paths except under `diff.relative`,
 * which it still follows.
 *
 * The text is a plain unified diff with `a/` and `b/` prefixes. The flags that are always passed turn off colour codes
 * (`color.ui`, `color.diff`), an external diff tool (`diff.external`, a
 * `diff.<driver>.command`), textconv conversion, other prefixes
 * (`diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix`,
 * `diff.dstPrefix`) and `diff.relative`, which with a cwd below the
 * repository root would drop changes outside it. They also keep a submodule
 * change as a `Subproject commit` patch, whatever `diff.submodule` says, and
 * the context at `context` lines (default three), whatever `diff.context`,
 * `diff.interHunkContext` or the `GIT_DIFF_OPTS` environment variable says.
 *
 * Other settings still change the text, so a caller that compares or counts
 * lines across machines should know them: rename detection (`diff.renames`,
 * unless `findRenames` pins it on, and `diff.renameLimit`), `diff.algorithm`
 * (which lines read as changed, so the line counts too),
 * `diff.indentHeuristic` (where a hunk starts), `diff.ignoreSubmodules` and
 * `submodule.<name>.ignore` (whether a submodule change is shown at all),
 * `core.quotePath` (whether a non-ASCII path is C-quoted), `diff.orderFile`
 * (the order of the files), `diff.suppressBlankEmpty` (a blank context line
 * loses its leading space), `core.abbrev` (the length of the `index` line's
 * hashes), a `diff.<driver>.xfuncname` (the function name after `@@`), and a
 * `-diff` or `binary` attribute (`Binary files … differ` in place of a
 * patch, unless `binary` is set). Clean filters and end-of-line conversion
 * (`core.autocrlf`, `text`, `eol` and `filter` attributes) change the
 * working-tree content git compares.
 *
 * The rev is followed by `--`, so git never reads it as a
 * path: a rev that names a file but no revision throws, and a branch that
 * shares its name with a file works.
 *
 * The text is decoded as UTF-8. A text file whose lines are not valid UTF-8
 * comes back with U+FFFD in them, and the patch no longer applies. For a
 * patch that must replay byte for byte, run the same argv through
 * `rawBytesChecked`, with `env: { GIT_DIFF_OPTS: '' }` (git ignores an empty
 * value) so the context stays as asked.
 *
 * `absent: []`. A rev that does not resolve exits 128, and outside a
 * repository `git diff` exits 129. Both throw, so "git failed" never reads as
 * "no diff". `git.try.diffText` reports them as `{ ok: false }`.
 */
export function diffText(rev?: string | undefined, opts: DiffTextOptions = {}): GitVerb<string> {
  const argv = ['diff', ...PLAIN_PATCH, unifiedArg('diffText', opts.context)]
  if (opts.staged === true) argv.push('--cached')
  if (opts.binary === true) argv.push('--binary')
  if (opts.findRenames === true) argv.push('-M')
  pushRevAndPaths(argv, optionalPositional('diffText', 'rev', rev), opts.paths)
  return { argv, env: PLAIN_PATCH_ENV, absent: NONE, parse: (r) => r.stdout }
}

/**
 * One untracked file rendered as an all-added diff (`diff --no-color
 * --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative
 * --submodule=short --inter-hunk-context=0 --unified=<context> --no-index --
 * /dev/null <path>`, with `GIT_DIFF_OPTS` removed from git's environment), so a new
 * file reaches a consumer in the same shape as a modified one: the flags are
 * the ones {@link diffText} passes, and the text is as plain. An empty
 * existing file still gives a diff header. `context` is checked but does not
 * change the text (see {@link DiffAddedFileOptions.context}).
 *
 * `--no-index` exits 1 whenever the inputs differ, which for a real file is
 * always, so exit 1 is the success case. git also exits 1, with empty stdout,
 * for a path it cannot access; that throws the classified failure. So does any
 * other exit, such as 128 for a file it cannot read.
 */
export function diffAddedFile(relPath: string, opts: DiffAddedFileOptions = {}): GitVerb<string> {
  return {
    argv: [
      'diff',
      ...PLAIN_PATCH,
      unifiedArg('diffAddedFile', opts.context),
      '--no-index',
      '--',
      '/dev/null',
      relPath,
    ],
    env: PLAIN_PATCH_ENV,
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0 && r.stdout === '') throw new CommandFailed(ranArgv, r)
      return r.stdout
    },
  }
}

/** Options for {@link diffNoIndex}. */
export interface DiffNoIndexOptions {
  /**
   * `--unified=<n>`: lines of context around each change; 3 when omitted.
   * Checked as {@link DiffTextOptions.context}. Not with `stat` or `numstat`,
   * since git prints a patch for it.
   */
  context?: number | undefined
  /** `--binary`: a binary diff `git apply` can take. Not with `stat` or `numstat`. */
  binary?: boolean | undefined
  /** `-M`: detect renames, for two directories. */
  findRenames?: boolean | undefined
  /** `--stat` in place of the patch: git's per-file summary. */
  stat?: boolean | undefined
  /** `--numstat` in place of the patch: `<added>\t<deleted>\t<path>` per file. */
  numstat?: boolean | undefined
}

/**
 * The diff between two paths on disk (`git diff --no-color --no-ext-diff
 * --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative
 * --submodule=short --inter-hunk-context=0 (--unified=<context> | --stat |
 * --numstat) [--binary] [-M] --no-index -- <a> <b>`, with `GIT_DIFF_OPTS`
 * removed and `LC_ALL=C`), files or directories, inside a repository or not:
 * it needs no repository at all. The patch flags are the ones {@link diffText}
 * pins, so the text is as plain. Paths are read from the client's cwd.
 *
 * Exit 1 means the two differ, an answer: the diff text is returned. Exit 0
 * is no difference, `''`. git also exits 1 for a path it cannot access, so
 * exit 1 with empty stdout, or with an `error:` or `fatal:` line on stderr,
 * throws the classified failure, as does a usage error (129). A path that is
 * exactly `-`, which git reads as stdin, throws a `TypeError`: pass `./-` for a
 * file named `-`. So do `stat` with `numstat`, and either with `context` or
 * `binary`.
 */
export function diffNoIndex(a: string, b: string, opts: DiffNoIndexOptions = {}): GitVerb<string> {
  const path = (param: string, value: string): string => {
    if (value === '-') {
      throw new TypeError(
        `typed-git: diffNoIndex: ${param} is "-", which git reads as stdin; pass "./-" for a file named -`,
      )
    }
    return value
  }
  const summary = opts.stat === true || opts.numstat === true
  if (opts.stat === true && opts.numstat === true) {
    throw new TypeError('typed-git: diffNoIndex: stat and numstat are exclusive')
  }
  if (summary && (opts.context !== undefined || opts.binary === true)) {
    throw new TypeError(
      'typed-git: diffNoIndex: context and binary make a patch; not with stat or numstat',
    )
  }
  const argv = ['diff', ...PLAIN_PATCH]
  if (opts.stat === true) argv.push('--stat')
  else if (opts.numstat === true) argv.push('--numstat')
  else argv.push(unifiedArg('diffNoIndex', opts.context))
  if (opts.binary === true) argv.push('--binary')
  if (opts.findRenames === true) argv.push('-M')
  argv.push('--no-index', '--', path('a', a), path('b', b))
  return {
    argv,
    env: { ...PLAIN_PATCH_ENV, ...C_LOCALE },
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0 && (r.stdout === '' || hasErrorLine(r.stderr))) {
        throw new CommandFailed(ranArgv, r)
      }
      return r.stdout
    },
  }
}

/**
 * The paths and statuses one commit changed (`git diff-tree --name-status -z`).
 *
 * `diffNameStatus` for a commit rather than the worktree or index, sharing
 * that verb's parser and its {@link DiffEntry} rows. `--no-commit-id` keeps
 * the sha out of the records.
 *
 * `absent: []` — a rev that does not resolve exits 128 and throws.
 *
 * For per-file line counts use {@link diffTreeNumstat}: git rejects
 * `--numstat` together with `--name-status` (exit 129), so the two shapes are
 * two verbs.
 */
export function diffTree(rev: string, opts: DiffTreeOptions = {}): GitVerb<DiffEntry[]> {
  const argv = ['diff-tree', '-r', '--no-commit-id']
  if (opts.root) argv.push('--root')
  if (opts.noRenames) argv.push('--no-renames')
  if (opts.findRenames) argv.push('-M')
  argv.push('--name-status', '-z')
  pushRevAndPaths(argv, positional('diffTree', 'rev', rev), opts.paths)
  return { argv, absent: NONE, parse: nameStatusEntries }
}

/** One row of a `--numstat` diff. */
export interface NumstatEntry {
  path: string
  /** Added lines, or null for a binary file, where git prints `-`. */
  linesAdded: number | null
  /** Deleted lines, or null for a binary file. */
  linesDeleted: number | null
}

/**
 * Per-file line counts for one commit (`git diff-tree --numstat -z`).
 *
 * The counting twin of {@link diffTree}, with the same options except
 * `findRenames`, which it leaves out: without `-M` a rename is a deleted and
 * an added path, each with its own counts. A binary file has no line counts:
 * git prints `-` for both, which reads back as `null`.
 *
 * `absent: []` — a rev that does not resolve exits 128 and throws.
 */
export function diffTreeNumstat(rev: string, opts: DiffTreeOptions = {}): GitVerb<NumstatEntry[]> {
  const argv = ['diff-tree', '-r', '--no-commit-id']
  if (opts.root) argv.push('--root')
  if (opts.noRenames) argv.push('--no-renames')
  argv.push('--numstat', '-z')
  pushRevAndPaths(argv, positional('diffTreeNumstat', 'rev', rev), opts.paths)
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      // A count that is neither a number nor `-` is output this verb cannot read.
      const count = (field: string): number | null => {
        if (field === '-') return null
        if (!DIGITS.test(field)) throw new CommandFailed(ranArgv, r)
        return Number(field)
      }
      const out: NumstatEntry[] = []
      for (const record of nulFields(r)) {
        // `<added>\t<deleted>\t<path>`: only the first two tabs separate, and
        // the rest of the record is the path — raw bytes, tabs included,
        // because `-z` turns off git's quoting. Splitting on every tab would
        // truncate a path that contains one.
        const firstTab = record.indexOf('\t')
        const secondTab = firstTab < 0 ? -1 : record.indexOf('\t', firstTab + 1)
        if (secondTab < 0) continue
        const added = record.slice(0, firstTab)
        const deleted = record.slice(firstTab + 1, secondTab)
        out.push({
          path: record.slice(secondTab + 1),
          linesAdded: count(added),
          linesDeleted: count(deleted),
        })
      }
      return out
    },
  }
}

/** Options for {@link grep}. */
export interface GrepOptions {
  /** `-E` — extended POSIX regular expressions. */
  extendedRegexp?: boolean | undefined
  /** `-n` — prefix each hit with its line number. */
  lineNumber?: boolean | undefined
  /** `--no-color` — never emit SGR escapes, whatever the config says. */
  noColor?: boolean | undefined
  /**
   * Search this tree-ish instead of the working tree. Each hit is then
   * prefixed `<rev>:`, as git prints it. `--` follows it, so a branch named
   * like a folder is read as the branch.
   */
  rev?: string | undefined
  /** Pathspecs, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * Matching lines from the working tree (`git grep`), verbatim.
 *
 * `absent: [1]`: `git grep` exits 1 for "no matches", a legitimate answer. A
 * real failure is 128 (not a repository, an unbalanced regex) or 129 (a usage
 * error), and those throw.
 *
 * One limit: a pathspec that matches no file also exits 1, so a mistyped path
 * reads as "no matches" rather than as an error. git gives no way to tell the
 * two apart.
 *
 * Lines, not `-z`: the output is `path:line:text`, not a path listing, and `-z`
 * only changes the separator after the path — a caller still has to split the
 * record, and would then have to do it two different ways.
 */
export function grep(pattern: string, opts: GrepOptions = {}): GitVerb<string[]> {
  const argv = ['grep']
  if (opts.lineNumber) argv.push('-n')
  if (opts.extendedRegexp) argv.push('-E')
  if (opts.noColor) argv.push('--no-color')
  // `-e` marks the pattern as a pattern, so one that starts with `-` is searched for.
  argv.push('-e', pattern)
  pushRevAndPaths(argv, optionalPositional('grep', 'rev', opts.rev), opts.paths)
  return { argv, absent: [1], parse: lines }
}

/**
 * True iff `a` is an ancestor of `b` (`git merge-base --is-ancestor`).
 *
 * A boolean carried entirely by the exit code. `absent: [1]` — measured: `b`
 * reachable from `a` → 0; a genuine "no", diverged or unrelated alike → 1; a
 * rev that does not resolve → **128, which throws**. A typo'd rev must never
 * read as "not an ancestor", because that answer is usually the one that lets
 * a caller delete something.
 */
export function isAncestor(a: string, b: string): GitVerb<boolean> {
  return {
    argv: [
      'merge-base',
      '--is-ancestor',
      positional('isAncestor', 'a', a),
      positional('isAncestor', 'b', b),
    ],
    absent: [1],
    parse: (r) => r.exitCode === 0,
  }
}

/** Commits each side of a fork point has that the other does not. */
export interface AheadBehind {
  /** Commits on `tip` that are not on `base`. */
  ahead: number
  /** Commits on `base` that are not on `tip`. */
  behind: number
}

/** One line of `git cherry`: a commit on the head side and whether the upstream has its patch. */
export interface CherryEntry {
  /** The full sha of the commit that is on the head side only. */
  sha: string
  /** True for `-`: a commit on the upstream side has the same patch id. False for `+`. */
  equivalent: boolean
}

/**
 * Which commits `head` has that `upstream` lacks, and for each one whether
 * `upstream` carries a commit with the same patch id (`git cherry`). Oldest
 * first. Merge commits are not listed.
 *
 * `absent: []`: an unresolvable rev exits 128 and throws. Empty output is a
 * real answer (`head` has nothing `upstream` lacks), so a caller that needs at
 * least one commit checks the length. A line that is not `+ <sha>` or
 * `- <sha>` throws rather than reading as an entry or being skipped.
 */
export function cherry(upstream: string, head?: string): GitVerb<CherryEntry[]> {
  const argv = ['cherry', positional('cherry', 'upstream', upstream)]
  if (head !== undefined) argv.push(positional('cherry', 'head', head))
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      const out: CherryEntry[] = []
      for (const line of r.stdout.split('\n')) {
        if (line === '') continue
        const m = /^([+-]) ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(line)
        if (m === null) throw new CommandFailed(ranArgv, r)
        out.push({ sha: m[2]!, equivalent: m[1] === '-' })
      }
      return out
    },
  }
}

/** Options for {@link commitTree}. */
export interface CommitTreeOptions {
  /** Parent commits, in order (`-p`). None makes a root commit. */
  parents?: string[] | undefined
  /** The commit message (`-m`). */
  message: string
}

/**
 * Write a commit object for `tree` and print its sha (`git commit-tree`).
 *
 * It writes an object and no ref, and leaves the index and working tree alone.
 * git needs an author and committer identity; without one it exits 128 and
 * this throws. `absent: []`, and a reply that is not a sha throws.
 */
export function commitTree(tree: string, opts: CommitTreeOptions): GitVerb<string> {
  const argv = ['commit-tree', positional('commitTree', 'tree', tree)]
  for (const parent of opts.parents ?? []) {
    argv.push('-p', positional('commitTree', 'parent', parent))
  }
  argv.push('-m', opts.message)
  return { argv, absent: NONE, parse: shaReply }
}

/**
 * Load `rev`'s tree into the index (`git read-tree <rev>`), replacing it.
 *
 * It leaves the working tree alone. Run it with `env: { GIT_INDEX_FILE }` on
 * the call to seed a temporary index, so the repository's own index is not
 * touched. `absent: []`.
 */
export function readTree(rev: string): GitVerb<void> {
  return { argv: ['read-tree', positional('readTree', 'rev', rev)], absent: NONE, parse: nothing }
}

/**
 * Write the index as a tree object and print its sha (`git write-tree`).
 *
 * It writes objects and no ref. A conflicted index makes git exit 128 and
 * this throws; a reply that is not a sha throws. `absent: []`.
 */
export function writeTree(): GitVerb<string> {
  return { argv: ['write-tree'], absent: NONE, parse: shaReply }
}

/** A full object id in either hash format: 40 hex digits (SHA-1) or 64 (SHA-256). */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** The one sha a plumbing verb prints. Anything else throws rather than reading as an id. */
function shaReply(r: CommandResult, ranArgv: string[]): string {
  const sha = r.stdout.trim()
  if (!FULL_SHA.test(sha)) throw new CommandFailed(ranArgv, r)
  return sha
}

/** Options for {@link hashObject}. */
export interface HashObjectOptions {
  /**
   * `-w`: also write the blob into the object store; without it only the sha is computed.
   */
  write?: boolean | undefined
  /**
   * `-t <type>`: hash the content as this object type rather than a blob.
   * git checks that a `tree`, `commit` or `tag` is well formed; empty content
   * with `type: 'tree'` is the empty tree.
   */
  type?: ObjectType | undefined
}

/** The object types `hash-object -t` takes. */
export type ObjectType = 'blob' | 'tree' | 'commit' | 'tag'

const OBJECT_TYPES: ReadonlySet<string> = new Set(['blob', 'tree', 'commit', 'tag'])

function objectTypeArgs(verb: string, type: ObjectType | undefined): string[] {
  if (type === undefined) return []
  if (!OBJECT_TYPES.has(type)) {
    throw new TypeError(
      `typed-git: ${verb}: type must be blob, tree, commit or tag (got ${JSON.stringify(type)})`,
    )
  }
  return ['-t', type]
}

/**
 * The blob sha of `content`, and with `{ write: true }` the blob itself
 * written to the object store (`git hash-object [-w] --stdin`).
 *
 * `content` goes to git on stdin as UTF-8, so the blob holds exactly those
 * bytes: input from stdin skips the clean filters and line-ending
 * conversion that `.gitattributes` would apply to a file. A string cannot
 * carry arbitrary bytes, so binary content is not supported.
 *
 * `absent: []`, and a reply that is not a sha throws.
 */
export function hashObject(content: string, opts: HashObjectOptions = {}): GitVerb<string> {
  const argv = ['hash-object', ...objectTypeArgs('hashObject', opts.type)]
  if (opts.write) argv.push('-w')
  argv.push('--stdin')
  return { argv, input: content, absent: NONE, parse: shaReply }
}

/**
 * One entry of a tree written by {@link mktree}: a name in that tree, not a
 * path through it. A row of {@link lsTree} without `recursive` has this shape,
 * so `mktree(lsTree(rev))` writes the same tree back.
 */
export interface MktreeEntry {
  /**
   * `100644` (file), `100755` (executable), `120000` (symlink), `040000`
   * (tree) or `160000` (submodule commit). Any other mode throws.
   */
  mode: string
  /**
   * The object type. Each mode has one, so it may be left out; when given,
   * it must be the mode's type.
   */
  type?: 'blob' | 'tree' | 'commit' | undefined
  /** The full sha of an object already in the store. */
  sha: string
  /**
   * The entry's name: no `/`, no NUL, not empty, `.`, `..`, or a name git
   * reads as `.git` (see {@link mktree}).
   */
  path: string
}

/** The object type each tree mode git writes stands for. */
const TREE_MODE_TYPES: Readonly<Record<string, NonNullable<MktreeEntry['type']>>> = {
  '100644': 'blob',
  '100755': 'blob',
  '120000': 'blob',
  '040000': 'tree',
  '160000': 'commit',
}

/** Code points HFS+ ignores in a name (git's `next_hfs_char`). */
const HFS_IGNORED = /[\u200C-\u200F\u202A-\u202E\u206A-\u206F\uFEFF]/gu

/** Lower-case the ASCII letters only, as git does against its ASCII needles. */
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase())

/**
 * HFS+ reads `name` as `.<needle>` (git's `is_hfs_dot_generic`): equal to it
 * in ASCII letter case once the ignorable code points are dropped.
 */
function hfsReadsAs(name: string, needle: string): boolean {
  return asciiLower(name.replace(HFS_IGNORED, '')) === `.${needle}`
}

/**
 * NTFS drops trailing dots and spaces, and a `:` starts an alternate data
 * stream. True when `rest` holds only dots and spaces before its end or a `:`.
 */
function ntfsTailIsEmpty(rest: string): boolean {
  return /^[. ]*(?:$|:)/.test(rest)
}

/**
 * The part of `name` git's HFS+ check reads (`is_hfs_dot_generic`), which
 * ends a name at a directory separator. On Windows a backslash is one, so
 * there it is the part before the first backslash; elsewhere all of it.
 */
function hfsPart(name: string): string {
  return process.platform === 'win32' ? name.split('\\')[0]! : name
}

/**
 * A name git's fsck reports as `hasDotgit` (git's `is_hfs_dotgit` and
 * `is_ntfs_dotgit`, which checks each part between backslashes), and checkout refuses on every platform.
 */
function readsAsDotGit(name: string): boolean {
  if (hfsReadsAs(hfsPart(name), 'git')) return true
  for (const part of name.split('\\')) {
    const lower = asciiLower(part)
    if (lower.startsWith('.git') && ntfsTailIsEmpty(part.slice(4))) return true
    if (lower.startsWith('git~1') && ntfsTailIsEmpty(part.slice(5))) return true
    if (part.includes(':')) return false
  }
  return false
}

/**
 * A name git's fsck treats as `.gitmodules`: its HFS+ spelling
 * (`is_hfs_dotgitmodules`, on {@link hfsPart}), or an NTFS spelling
 * (`is_ntfs_dotgitmodules`) of the whole name or of what follows any
 * backslash in it, as fsck's `fsck_tree` tests them. So `x\.gitmodules` is
 * `.gitmodules` on every platform, and `.gitmodules\x` only on Windows.
 */
function readsAsDotGitmodules(name: string): boolean {
  if (hfsReadsAs(hfsPart(name), 'gitmodules')) return true
  if (ntfsReadsAsDotGitmodules(name)) return true
  for (let i = name.indexOf('\\'); i !== -1; i = name.indexOf('\\', i + 1)) {
    if (ntfsReadsAsDotGitmodules(name.slice(i + 1))) return true
  }
  return false
}

/**
 * NTFS reads `name` as `.gitmodules` (git's `is_ntfs_dotgitmodules`): any
 * letter case with its NTFS tail, the short names `gitmod~1` to `~4`, and
 * the 8.3 fallback short name, whose prefix `gi7eba` git took from a hash of
 * the long name. A backslash does not end the name here.
 */
function ntfsReadsAsDotGitmodules(name: string): boolean {
  const lower = asciiLower(name)
  if (lower.startsWith('.gitmodules')) return ntfsTailIsEmpty(name.slice(11))
  if (/^gitmod~[1-4]/.test(lower)) return ntfsTailIsEmpty(name.slice(8))
  // The fallback: a leading part of `gi7eba` (at most six characters), `~`,
  // a digit 1-9, then digits up to eight characters. This follows git's loop
  // step for step, so a `~` at index 7 reads one character past eight.
  const prefix = 'gi7eba'
  let sawTilde = false
  let i = 0
  for (; i < 8; i++) {
    const c = lower[i]
    if (c === undefined) return false
    if (sawTilde) {
      if (c < '0' || c > '9') return false
    } else if (c === '~') {
      i++
      const d = lower[i]
      if (d === undefined || d < '1' || d > '9') return false
      sawTilde = true
    } else if (i >= 6 || c !== prefix[i]) {
      return false
    }
  }
  return ntfsTailIsEmpty(name.slice(i))
}

/**
 * Write a tree object holding `entries` and return its sha (`git mktree -z`).
 * No entries writes the empty tree.
 *
 * The entries go to git on stdin, NUL-terminated, so a name may hold spaces,
 * tabs or newlines; git sorts them into tree order itself.
 *
 * Throws a `TypeError` before git runs for a duplicate, empty, `.`, `..`,
 * `/`- or NUL-bearing name, a name git reads as `.git`, a `.gitmodules` that
 * is not a file, an unknown mode, a sha that is not a full sha, and a type
 * that does not match the mode. `git mktree` writes most of these, but
 * `git fsck --strict` reports them. `docs/planning/decisions/D-03-plumbing-verbs.md`
 * lists the NTFS and HFS+ spellings.
 *
 * Every sha must name an object already in the store, of the entry's type,
 * except a submodule (`160000`) commit, which git does not check; otherwise
 * git exits 128 and this throws. `absent: []`, and a reply that is not a
 * sha throws.
 */
export function mktree(entries: readonly MktreeEntry[]): GitVerb<string> {
  const names = new Set<string>()
  const records: string[] = []
  for (const { mode, type: given, sha, path } of entries) {
    const bad = (why: string) =>
      new TypeError(`typed-git: mktree: entry ${JSON.stringify(path)} ${why}`)
    const type = TREE_MODE_TYPES[mode]
    if (type === undefined) throw bad(`has mode ${JSON.stringify(mode)}, which git does not write`)
    if (given !== undefined && given !== type) {
      throw bad(`has type ${JSON.stringify(given)}, but mode ${mode} is a ${type}`)
    }
    if (!FULL_SHA.test(sha)) throw bad(`needs a full sha (got ${JSON.stringify(sha)})`)
    if (path === '' || path === '.' || path === '..' || readsAsDotGit(path)) {
      throw bad('is not a name git allows in a tree')
    }
    if (path.includes('/') || path.includes('\x00')) {
      throw bad('must be one name, without "/" or NUL')
    }
    if (mode !== '100644' && mode !== '100755' && readsAsDotGitmodules(path)) {
      throw bad(`is read by git as .gitmodules, which must be a file (got mode ${mode})`)
    }
    if (names.has(path)) throw bad('appears twice')
    names.add(path)
    records.push(`${mode} ${type} ${sha}\t${path}\x00`)
  }
  return { argv: ['mktree', '-z'], input: records.join(''), absent: NONE, parse: shaReply }
}

/**
 * How far `tip` has diverged from `base`
 * (`git rev-list --left-right --count base...tip`).
 *
 * The verb owns the field order: git prints the left count first, and left is
 * `base` — so the first number is *behind*, not ahead.
 *
 * `absent: []` — unrelated histories are still a counted answer (exit 0); a
 * rev that does not resolve exits 128 and throws.
 */
export function aheadBehind(base: string, tip: string): GitVerb<AheadBehind> {
  positional('aheadBehind', 'tip', tip)
  const argv = [
    'rev-list',
    '--left-right',
    '--count',
    `${positional('aheadBehind', 'base', base)}...${tip}`,
    // `--` so git never reads the range as a path.
    '--',
  ]
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      const m = /^(\d+)\s+(\d+)/.exec(r.stdout)
      // Exit 0 with output we cannot read is not an answer; reporting it as
      // 0/0 would be indistinguishable from "in sync", the one state a caller
      // acts on.
      if (m === null) throw new CommandFailed(ranArgv, r)
      return { behind: Number(m[1]), ahead: Number(m[2]) }
    },
  }
}

/**
 * Configured remote names (`git remote`).
 *
 * `absent: []` — a repository with no remotes is exit 0 with empty stdout.
 * Outside a repository git exits 128 and this throws.
 */
export function remotes(): GitVerb<string[]> {
  return { argv: ['remote'], absent: NONE, parse: trimmedLines }
}

/** Options for {@link remoteGetUrl} and {@link remoteGetUrls}. */
export interface RemoteGetUrlOptions {
  /**
   * `--push` — the push URL. git falls back to the fetch URL when the remote
   * sets no `pushurl`.
   */
  push?: boolean | undefined
}

/**
 * A remote's fetch URL (`git remote get-url <name>`), or null when no remote
 * by that name is configured. With `push`, its push URL. When a remote has
 * several URLs this is the first; {@link remoteGetUrls} gives them all.
 *
 * `absent: [2]` — measured: git reports an unknown remote as exit 2, not 1 or
 * 128. Outside a repository it exits 128 and this throws.
 */
export function remoteGetUrl(name: string, opts: RemoteGetUrlOptions = {}): GitVerb<string | null> {
  const argv = ['remote', 'get-url']
  if (opts.push) argv.push('--push')
  argv.push(positional('remoteGetUrl', 'name', name))
  return { argv, absent: [2], parse: trimmedOrNull }
}

/**
 * Every URL a remote has (`git remote get-url --all <name>`), or `[]` when no
 * remote by that name is configured (exit 2).
 *
 * A remote can carry several URLs (`remote set-url --add`). A caller that
 * checks a remote before deleting something compares all of them, not the
 * first.
 */
export function remoteGetUrls(name: string, opts: RemoteGetUrlOptions = {}): GitVerb<string[]> {
  const argv = ['remote', 'get-url', '--all']
  if (opts.push) argv.push('--push')
  argv.push(positional('remoteGetUrls', 'name', name))
  return { argv, absent: [2], parse: trimmedLines }
}

/**
 * The branch a remote's HEAD points at, as a full refname such as
 * `refs/heads/main` (`git ls-remote --symref <remote> HEAD`).
 *
 * It asks the remote over the network. {@link symbolicRef} on
 * `refs/remotes/<remote>/HEAD` reads the local copy instead, which a clone
 * may never have set.
 *
 * `absent: []`. null means the remote answered but names no default branch:
 * an empty repository, or a detached HEAD. An unreachable remote exits 128
 * and throws.
 */
export function remoteHead(remote: string): GitVerb<string | null> {
  return {
    argv: ['ls-remote', '--symref', positional('remoteHead', 'remote', remote), 'HEAD'],
    absent: NONE,
    parse(r) {
      // `ref: refs/heads/main<TAB>HEAD`, then the `<sha><TAB>HEAD` row.
      for (const line of splitLines(r.stdout)) {
        const m = /^ref: (\S+)\tHEAD$/.exec(line)
        if (m !== null) return m[1]!
      }
      return null
    },
  }
}

// ── mutations ───────────────────────────────────────────────────────────────
//
// absent: [], so any non-zero exit throws the classified failure, unless the
// verb declares a code whose failure is an answer (see its own `absent`).

/** Options for {@link fetch}. */
export interface FetchOptions {
  /**
   * `true`: `--prune`, drop remote-tracking refs the remote no longer has.
   * `false`: `--no-prune`, which beats `fetch.prune` and `remote.<name>.prune`
   * in the repository's config. Absent: neither flag, so that config decides.
   */
  prune?: boolean | undefined
  /**
   * `--refmap=<refspec>` — the refspec that maps the refs named on the command
   * line to the refs they update, in place of the remote's configured
   * `remote.<name>.fetch` lines. `''` gives `--refmap=`, an empty map: only the
   * refspecs given are written. Without it, git also updates every ref a
   * configured fetch line maps a fetched ref to, forced when the line starts
   * with `+`, even when refspecs are given; a line such as
   * `+refs/heads/x:refs/heads/x` then overwrites a local branch. Not on
   * {@link fetchMany}: git ignores `--refmap` with `--multiple`.
   */
  refmap?: string | undefined
  /** `--quiet` — suppress the progress report on stderr. */
  quiet?: boolean | undefined
  /**
   * `--no-write-fetch-head` — do not touch `.git/FETCH_HEAD`.
   *
   * The flag a fetch running beside other work wants: FETCH_HEAD is one file
   * per repository, so two concurrent fetches in the same store race over it
   * and a caller that only wanted refs updated gets a corrupted one.
   */
  noWriteFetchHead?: boolean | undefined
  /**
   * `--depth=<n>` — limit the fetched history to `n` commits from each tip.
   * Anything but a positive integer throws a `TypeError`.
   */
  depth?: number | undefined
  /** `--no-tags` — fetch no tags beyond those the refspecs name. */
  noTags?: boolean | undefined
}

/**
 * `git fetch <remote> [refspec…]`.
 *
 * `absent: []` — nothing about a failed fetch is an answer. A caller that
 * tolerates an unreachable remote uses `git.try.fetch(…)`.
 *
 * `refspec` takes an array, for fetching several refs in one invocation.
 */
export function fetch(
  remote: string,
  refspec?: string | string[] | undefined,
  opts: FetchOptions = {},
): GitVerb<void> {
  const argv = ['fetch']
  if (opts.quiet) argv.push('--quiet')
  pushFetchFlags(argv, opts)
  if (opts.depth !== undefined) argv.push(depthArg('fetch', opts.depth))
  if (opts.noTags) argv.push('--no-tags')
  argv.push(positional('fetch', 'remote', remote))
  if (refspec !== undefined) {
    for (const spec of typeof refspec === 'string' ? [refspec] : refspec) {
      argv.push(positional('fetch', 'refspec', spec))
    }
  }
  return { argv, absent: NONE, parse: nothing }
}

/** The flags {@link fetch} and {@link fetchMany} share, after `--quiet`. */
function pushFetchFlags(argv: string[], opts: Omit<FetchOptions, 'depth'>): void {
  if (opts.prune === true) argv.push('--prune')
  else if (opts.prune === false) argv.push('--no-prune')
  if (opts.refmap !== undefined) argv.push(`--refmap=${opts.refmap}`)
  if (opts.noWriteFetchHead) argv.push('--no-write-fetch-head')
}

/**
 * Options for {@link fetchMany}. No `refmap`: with `--multiple`, git fetches
 * each remote by its configured fetch lines and ignores `--refmap`.
 */
export interface FetchManyOptions extends Omit<FetchOptions, 'depth' | 'refmap'> {
  /**
   * `--jobs=<n>` — fetch up to `n` remotes at once. Default: git's own
   * (`fetch.parallel`, 1 unless set). Anything but a positive integer throws a
   * `TypeError`.
   */
  jobs?: number | undefined
}

/**
 * `git fetch --multiple <remote>…`: every remote in one invocation, in
 * parallel with `jobs`. Git fetches each remote it can and exits non-zero
 * when any failed, naming it on stderr; the classified failure carries that
 * text. Throws a `TypeError` for an empty list.
 */
export function fetchMany(remotes: readonly string[], opts: FetchManyOptions = {}): GitVerb<void> {
  if (remotes.length === 0) throw new TypeError('typed-git: fetchMany: no remote given')
  const argv = ['fetch', '--multiple']
  if (opts.quiet) argv.push('--quiet')
  // A `refmap` from an untyped caller is dropped, not passed for git to ignore.
  pushFetchFlags(argv, { ...opts, refmap: undefined })
  if (opts.noTags) argv.push('--no-tags')
  if (opts.jobs !== undefined) {
    if (!Number.isSafeInteger(opts.jobs) || opts.jobs < 1) {
      throw new TypeError(
        `typed-git: fetchMany: jobs must be a positive integer (got ${shown(opts.jobs)})`,
      )
    }
    argv.push(`--jobs=${opts.jobs}`)
  }
  for (const remote of remotes) argv.push(positional('fetchMany', 'remote', remote))
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link add}. */
export interface AddOptions {
  /** `--all` — stage deletions and untracked files too, not just changes. */
  all?: boolean | undefined
  /** `--update` — stage changes and deletions to tracked files only. */
  update?: boolean | undefined
  /** `--intent-to-add` — record new files as empty so `git diff` lists them. */
  intentToAdd?: boolean | undefined
}

/** Stage paths. `--` precedes them, so a path starting with `-` is a path, not an option; flags go in `opts`. */
export function add(paths: string[], opts: AddOptions = {}): GitVerb<void> {
  const argv = ['add']
  if (opts.all) argv.push('--all')
  if (opts.update) argv.push('--update')
  if (opts.intentToAdd) argv.push('--intent-to-add')
  argv.push('--', ...paths)
  return { argv, absent: NONE, parse: nothing }
}

/** Flags shared by every {@link CommitOptions} message source. */
export interface CommitFlags {
  /** `--allow-empty` — commit even when nothing is staged. */
  allowEmpty?: boolean | undefined
  /** `--amend` — replace the previous commit rather than adding one. */
  amend?: boolean | undefined
  /** `--no-verify` — skip the commit hooks. */
  noVerify?: boolean | undefined
  /** `--signoff` — append a `Signed-off-by` trailer. */
  signoff?: boolean | undefined
  /**
   * `--author=<author>`: `Name <email>`, or a pattern git matches against
   * existing authors. The committer is still the configured identity.
   */
  author?: string | undefined
  /**
   * `-- <paths…>` — commit only these paths, as `git commit <paths>` does:
   * their current working-tree content is committed, and anything else
   * staged stays staged and out of the commit. Each path must be known to
   * git (tracked, or staged), or git refuses.
   *
   * An empty array throws a `TypeError`: git would read `commit --` as no
   * paths and commit everything staged.
   */
  paths?: string[] | undefined
}

/**
 * Options for {@link commit}. The message comes from exactly one source, and
 * the types refuse a mix: inline `-m` (`message`, optionally `body`), a file
 * (`messageFile`, `-F`), or a string fed on stdin (`messageStdin`, `-F -`).
 */
export type CommitOptions = CommitFlags &
  (
    | {
        /** The subject, as `-m`. */
        message?: string | undefined
        /** A second `-m`, rendered as the body after a blank line. */
        body?: string | undefined
        messageFile?: undefined
        messageStdin?: undefined
      }
    | {
        /** `-F <path>` — take the whole message from a file. */
        messageFile: string
        message?: undefined
        body?: undefined
        messageStdin?: undefined
      }
    | {
        /**
         * `-F -` — the whole message, fed on stdin through the runner's
         * `input`, so no temp file is needed. The bytes reach git unchanged
         * (git's default `whitespace` cleanup still applies, exactly as for a
         * file): a missing trailing newline is not added here, git adds it.
         */
        messageStdin: string
        message?: undefined
        body?: undefined
        messageFile?: undefined
      }
  )

/**
 * Commit with an inline message, a message file, or a stdin message (exactly
 * one source).
 *
 * `absent: []`. A failing commit hook is a failure, not an answer. Its output
 * goes to stdout, so a caller that must report it reads `e.failure.detail`,
 * which holds both streams, not stderr alone.
 */
export function commit(opts: CommitOptions): GitVerb<void> {
  if (opts.paths !== undefined && opts.paths.length === 0) {
    throw new TypeError('typed-git: commit: paths is empty; omit it to commit everything staged')
  }
  const pathArgs = opts.paths === undefined ? [] : ['--', ...opts.paths]
  const argv = ['commit']
  if (opts.allowEmpty) argv.push('--allow-empty')
  if (opts.amend) argv.push('--amend')
  if (opts.noVerify) argv.push('--no-verify')
  if (opts.signoff) argv.push('--signoff')
  // One token, so an author that starts with `-` is still the value.
  if (opts.author !== undefined) argv.push(`--author=${opts.author}`)
  if (opts.messageStdin !== undefined) {
    argv.push('-F', '-', ...pathArgs)
    return { argv, input: opts.messageStdin, absent: NONE, parse: nothing }
  }
  if (opts.messageFile !== undefined) argv.push('-F', opts.messageFile)
  else {
    argv.push('-m', opts.message ?? '')
    if (opts.body !== undefined) argv.push('-m', opts.body)
  }
  argv.push(...pathArgs)
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link configSet}. */
export interface ConfigSetOptions {
  /**
   * Which file to write. Omitted means git's default: `--local` inside a
   * repository, something else outside one.
   */
  scope?: ConfigScope | undefined
}

/** `git config <key> <value>` — the write twin of {@link configGet}. */
export function configSet(key: string, value: string, opts: ConfigSetOptions = {}): GitVerb<void> {
  const argv = ['config']
  if (opts.scope !== undefined) argv.push(`--${opts.scope}`)
  argv.push(positional('configSet', 'key', key), value)
  return { argv, absent: NONE, parse: nothing }
}

/**
 * `git config --remove-section <name>`: true when removed, false when there was
 * no such section. `absent: [128]` also covers "not a repository", which git
 * spells the same way, so `false` can also mean git could not ask. It has no
 * `soft` form.
 */
export function configRemoveSection(name: string): GitVerb<boolean> {
  return {
    argv: ['config', '--remove-section', positional('configRemoveSection', 'name', name)],
    absent: [128],
    parse: (r) => r.exitCode === 0,
  }
}

/** Options for {@link init}. */
export interface InitOptions {
  /** `--bare` — a store with no working tree. */
  bare?: boolean | undefined
  /** `-b` — the initial branch name, rather than git's configured default. */
  initialBranch?: string | undefined
  /** `--quiet` — suppress the "Initialized empty repository" line. */
  quiet?: boolean | undefined
}

/**
 * `git init [path]`. `path` defaults to the client's `cwd`.
 *
 * Pass `initialBranch`: without it the branch name comes from the developer's
 * `init.defaultBranch`, so a fixture assuming `main` fails on some machines.
 */
export function init(path?: string | undefined, opts: InitOptions = {}): GitVerb<void> {
  const argv = ['init']
  if (opts.quiet) argv.push('--quiet')
  if (opts.bare) argv.push('--bare')
  if (opts.initialBranch !== undefined) argv.push('-b', opts.initialBranch)
  const target = optionalPositional('init', 'path', path)
  if (target !== undefined) argv.push(target)
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link clone}. */
export interface CloneOptions {
  /**
   * `--depth=<n>` — a shallow clone with that much history. Anything but a
   * positive integer throws a `TypeError`.
   */
  depth?: number | undefined
  /**
   * `--branch <ref>` — the branch or tag to land on.
   *
   * A commit sha is NOT a `--branch` argument: git refuses one. Clone
   * without it and `checkout` the sha afterwards.
   */
  branch?: string | undefined
  /** `--bare` — a store with no working tree. */
  bare?: boolean | undefined
  /**
   * `--mirror` — a bare store that copies every ref of the source, and whose
   * `fetch` overwrites them. Implies `bare`.
   *
   * Its refspec `+refs/*:refs/*` covers every ref, tags included. So with
   * `mirror`, `noTags` has no effect, and `singleBranch` holds for the clone
   * only: a later fetch gets every ref. git refuses `mirror` with `branch`
   * (exit 128).
   */
  mirror?: boolean | undefined
  /** `--single-branch` — fetch only the branch the clone lands on. */
  singleBranch?: boolean | undefined
  /** `--no-tags` — fetch no tags, now or on a later fetch. */
  noTags?: boolean | undefined
  /** `--quiet` — suppress the progress lines. */
  quiet?: boolean | undefined
  /**
   * `--no-checkout`: clone the objects and refs and leave the work tree
   * empty, for a caller that checks out only part of it or reads objects only.
   */
  noCheckout?: boolean | undefined
}

/**
 * `git clone [--depth=n] [--branch ref] [--bare|--mirror] <url> [dest]`.
 *
 * The one verb in this table that does not run inside a repository — it
 * makes one. A client's `cwd` is where a relative `dest` resolves, and both
 * clients bind it the same way they bind every other call.
 */
export function clone(
  url: string,
  dest?: string | undefined,
  opts: CloneOptions = {},
): GitVerb<void> {
  const argv = ['clone']
  if (opts.quiet) argv.push('--quiet')
  if (opts.bare) argv.push('--bare')
  if (opts.mirror) argv.push('--mirror')
  if (opts.singleBranch) argv.push('--single-branch')
  if (opts.noTags) argv.push('--no-tags')
  if (opts.noCheckout) argv.push('--no-checkout')
  if (opts.depth !== undefined) argv.push(depthArg('clone', opts.depth))
  if (opts.branch !== undefined) argv.push('--branch', opts.branch)
  argv.push(positional('clone', 'url', url))
  const target = optionalPositional('clone', 'dest', dest)
  if (target !== undefined) argv.push(target)
  return { argv, absent: NONE, parse: nothing }
}

/**
 * A pinned `--force-with-lease`: `ref` must still be at `expect` for the push
 * to go through. `expect: null` pins "the ref does not exist", which is what a
 * create-only push wants.
 */
export interface ForceLease {
  /** Full remote ref, e.g. `refs/heads/feature`. */
  readonly ref: string
  /** The object id the remote ref is expected to hold; `null` for "absent". */
  readonly expect: string | null
}

/**
 * The `--force-with-lease=<ref>:<oid>` argument for `lease`. Pure, so display
 * text (a plan's command line) can share the exact spelling that is executed.
 *
 * An empty `ref` or `expect` is refused: the empty-oid spelling means "ref
 * must be absent", and reaching it from a missing sha by accident would turn
 * an intended pin into the wrong check. Absence is only ever `expect: null`.
 * Either throws a `TypeError`, as every argument check here does.
 */
export function forceWithLeaseArg(lease: ForceLease): string {
  if (lease.ref === '') throw new TypeError('force-with-lease: ref is empty')
  if (lease.expect === '') {
    throw new TypeError(
      `force-with-lease: empty expected oid for ${lease.ref}; use null for "absent"`,
    )
  }
  return `--force-with-lease=${lease.ref}:${lease.expect ?? ''}`
}

/** Options for {@link push}. */
export interface PushOptions {
  /**
   * `--force-with-lease`: a {@link ForceLease} to pin it, one lease per ref
   * for a multi-ref push, or `true` for the bare flag. `true` is the unsafe
   * form. It trusts whatever the local remote-tracking ref says, and a
   * background fetch can bring that up to date. The lease then blocks
   * nothing, and a concurrent push is overwritten. Pin the lease whenever the
   * expected remote sha is known. An empty list throws a `TypeError`.
   */
  forceWithLease?: boolean | ForceLease | readonly ForceLease[] | undefined
  /**
   * `--delete` — delete each `refspec` on the remote rather than pushing to
   * it. Combines with `forceWithLease`, so a pinned lease deletes the remote
   * ref only while it still holds the expected sha.
   */
  delete?: boolean | undefined
  /** `--atomic` — the remote updates every ref or none. */
  atomic?: boolean | undefined
}

/**
 * The `--force-with-lease` arguments for a `forceWithLease` option: none, the
 * bare flag, or one per pinned lease. An empty lease list throws a
 * `TypeError`: git would push with no lease at all.
 */
function forceWithLeaseArgs(
  verb: string,
  lease: boolean | ForceLease | readonly ForceLease[] | undefined,
): string[] {
  if (lease === undefined || lease === false) return []
  if (lease === true) return ['--force-with-lease']
  if (Array.isArray(lease)) {
    if (lease.length === 0) throw new TypeError(`typed-git: ${verb}: forceWithLease list is empty`)
    return lease.map(forceWithLeaseArg)
  }
  if (typeof lease === 'object' && lease !== null) return [forceWithLeaseArg(lease as ForceLease)]
  throw new Error(`force-with-lease: unsupported value ${JSON.stringify(lease)}`)
}

/**
 * The status character `git push --porcelain` prints for a ref: `' '`
 * fast-forward, `'+'` forced, `'-'` deleted, `'*'` new, `'!'` rejected, `'='`
 * up to date.
 */
export type PushFlag = ' ' | '+' | '-' | '*' | '!' | '='

/**
 * Why a ref was rejected, read from git's reason text. The wording each value
 * comes from, by git version, is in the README section "Pushing: a rejected
 * ref is a value".
 *
 * - `stale`: the lease check failed before anything was sent.
 * - `non-fast-forward`: the push needs a force (`non-fast-forward`, `fetch
 *   first`, `needs force`).
 * - `tag-exists`: the tag is there already. A retry fails the same way.
 * - `already-exists`: a create the remote lost to another writer.
 * - `ref-conflict`: the remote cannot hold this ref beside another, such as
 *   `<ref>` beside `<ref>/child`. Nothing raced.
 * - `lock-failed`: another writer moved or deleted the ref at the remote
 *   after the lease check passed.
 * - `hook-declined`: a remote hook refused the ref.
 * - `atomic-failed`: another ref of an `--atomic` push failed, so this one
 *   was not updated. The other ref carries the cause.
 * - `other`: anything else, kept in `rawReason` and `detail`. This includes
 *   a lock file in the way, an unwritable refs directory, and git's `new
 *   shallow roots not allowed`, `remote does not support deleting refs` and
 *   `remote failed to report status`.
 *
 * {@link PUSH_REJECTIONS} explains each one and links git's documentation.
 */
export type PushRejection =
  | 'stale'
  | 'non-fast-forward'
  | 'tag-exists'
  | 'already-exists'
  | 'ref-conflict'
  | 'lock-failed'
  | 'hook-declined'
  | 'atomic-failed'
  | 'other'

/** One entry of {@link PUSH_REJECTIONS}. */
export interface PushRejectionInfo {
  /** One line: what happened. */
  readonly message: string
  /** Why git refuses it, and how git words it by version. */
  readonly explanation: string
  /** What to do next. */
  readonly hint: string
  /** The section of git's documentation that covers it. */
  readonly docs: string
}

const GIT_PUSH_DOCS = 'https://git-scm.com/docs/git-push'

/**
 * A reference entry for every {@link PushRejection}: a one-line `message`, a
 * longer `explanation`, a `hint` and a link to git's documentation.
 *
 * ```ts
 * const info = PUSH_REJECTIONS[ref.rejection]
 * console.error(`${ref.dst}: ${info.message} ${info.hint} (${info.docs})`)
 * ```
 */
export const PUSH_REJECTIONS: Readonly<Record<PushRejection, PushRejectionInfo>> = Object.freeze({
  stale: {
    message: 'The remote ref is not where the lease expected it.',
    explanation:
      'With `--force-with-lease`, git compares the remote ref with the expected value before it sends anything. They differed, so someone else pushed to the ref since you last looked, and git refused rather than overwrite their work. A create-only lease fails this way when the ref exists. `remote ref updated since checkout` is the same check under `--force-if-includes`.',
    hint: 'Fetch, look at what changed, and push again with the new expected value.',
    docs: `${GIT_PUSH_DOCS}#Documentation/git-push.txt---force-with-lease`,
  },
  'non-fast-forward': {
    message: 'The push would discard commits on the remote.',
    explanation:
      'The remote ref has commits that the pushed commit does not contain, and the push was not forced. `fetch first` says the same when this git does not have the remote commits at all; `needs force` when the remote ref or the pushed object is not a commit.',
    hint: 'Fetch and integrate the remote commits, or force the push with a pinned lease.',
    docs: `${GIT_PUSH_DOCS}#_note_about_fast_forwards`,
  },
  'tag-exists': {
    message: 'The tag already exists on the remote.',
    explanation:
      'git does not move an existing tag unless the push is forced, so a retry fails the same way.',
    hint: 'Push a new tag name, or force the push if replacing the tag is intended.',
    docs: `${GIT_PUSH_DOCS}#_push_rules`,
  },
  'already-exists': {
    message: 'Another push created the ref first.',
    explanation:
      'The push would have created the ref, but when the remote locked it, it already existed: another writer won a race on the remote. git before 2.51 reports this as `failed to update ref`, with `reference already exists` in a `remote: error:` line.',
    hint: 'Fetch, look at the ref the other push created, and decide whether to push again.',
    docs: `${GIT_PUSH_DOCS}#Documentation/git-push.txt---force-with-lease`,
  },
  'ref-conflict': {
    message: 'The ref name collides with another ref on the remote.',
    explanation:
      'Ref names are paths, so `refs/heads/x` and `refs/heads/x/child` cannot both exist: one would have to be a file and a directory at once. The remote already has one of them. git before 2.51 reports this as `failed to update ref`, with the cause in a `remote: error:` line.',
    hint: 'Pick a name that is not a prefix or an extension of an existing ref, or delete the other ref first.',
    docs: `${GIT_PUSH_DOCS}#_output`,
  },
  'lock-failed': {
    message: 'The remote ref moved while the push was updating it.',
    explanation:
      'The lease check passed, but when the remote locked the ref to update it, the ref no longer held the expected value, or no longer existed. Another push won a race on the remote. git before 2.51 reports this as `failed to update ref`, with `is at … but expected …` in a `remote: error:` line.',
    hint: 'Treat it like a stale lease: fetch, look at what changed, and push again.',
    docs: `${GIT_PUSH_DOCS}#Documentation/git-push.txt---force-with-lease`,
  },
  'hook-declined': {
    message: 'A hook on the remote refused the push.',
    explanation:
      "The remote's `pre-receive` hook refuses the whole push; its `update` hook refuses one ref. GitHub reports branch protection as `protected branch hook declined`. The hook's own message is in the `remote:` lines on stderr.",
    hint: "Read the hook's message on stderr, which says what the remote requires.",
    docs: 'https://git-scm.com/docs/githooks#pre-receive',
  },
  'atomic-failed': {
    message: 'Another ref in this atomic push failed, so this one was not updated.',
    explanation:
      'With `--atomic` the remote updates every ref or none. This ref was fine on its own; another ref in the same push carries the real reason. The client says `atomic push failed` when it refused locally, the remote `atomic transaction failed`.',
    hint: 'Look at the other refs in the report for the cause.',
    docs: `${GIT_PUSH_DOCS}#Documentation/git-push.txt---atomic`,
  },
  other: {
    message: 'git refused the ref for a reason this library does not classify.',
    explanation:
      "The reason text is kept verbatim. Common ones are a stale lock file or an unwritable refs directory on the remote, and the remote's safety settings, such as `receive.denyCurrentBranch` or `receive.denyDeletes`.",
    hint: "Read the ref's raw reason and detail, and the remote lines on stderr.",
    docs: `${GIT_PUSH_DOCS}#_output`,
  },
})

/** The fields every ref line of `git push --porcelain` has. */
interface PushRefFields {
  /** The local side as git printed it: a ref, `HEAD`, a sha, or `''` for a delete. */
  src: string
  /** The remote ref. */
  dst: string
  /** The summary without the reason: `[rejected]`, `[new branch]`, `abc..def`. */
  summary: string
  /** The text in parentheses after the summary, or null when there is none. */
  rawReason: string | null
}

/**
 * One ref line of `git push --porcelain`. A rejected ref (`flag: '!'`)
 * carries its `rejection` and `detail`; check `flag` and TypeScript knows
 * which you have.
 */
export type PushRefResult =
  | (PushRefFields & {
      flag: '!'
      rejection: PushRejection
      /**
       * The remote's `cannot lock ref '<dst>': …` line for this ref, without
       * the `remote: error: ` prefix, or null when the remote printed none.
       * git prints it on stderr, apart from the ref line, and some versions
       * not at all. With several push URLs, a ref's lines are handed out in
       * the order the rejected refs appear.
       */
      detail: string | null
    })
  | (PushRefFields & { flag: Exclude<PushFlag, '!'>; rejection?: never; detail?: never })

/** What {@link push} returns. */
export interface PushReport {
  /** One entry per ref line. A remote with several push URLs repeats its refs. */
  refs: PushRefResult[]
  /** git's stderr, for the remote's own messages, such as a hook's reason. */
  stderr: string
}

/** `<flag>\t<src>:<dst>\t<summary>[ (<reason>)]` */
const PUSH_REF_LINE = /^([ +\-*!=])\t([^\t]*)\t(.*)$/
/**
 * A remote's per-ref lock error on stderr. git pads the line with spaces to
 * clear progress output; it uses an escape code only on a terminal, which
 * captured stderr never is.
 */
const LOCK_DETAIL = /^remote: (?:error: )?(cannot lock ref '([^']+)': .*?)\s*$/gm
/** git could not create the ref's lock file: one is in the way, or the directory is read-only. Not a race. */
const LOCK_FILE = /unable to create '[^']*\.lock'/

/**
 * The rejection for a reason and its detail. Two rules hold it together.
 * It matches on text, never on the local git version, because a `[remote
 * rejected]` reason is written by the remote's git. And `failed to update
 * ref` alone is never a race: a ref clash, an unwritable refs directory and a
 * stale lock all end that way, so only the detail can say more. A host may
 * put the whole lock error in the reason, so the detail patterns are tried on
 * both. The wordings are listed in the README section "Pushing: a rejected
 * ref is a value" and tested in `CANNED` in `tests/push.test.ts`.
 */
function pushRejection(reason: string | null, detail: string | null): PushRejection {
  const r = (reason ?? '').toLowerCase()
  const d = (detail ?? '').toLowerCase()
  if (r === 'stale info' || r === 'remote ref updated since checkout') return 'stale'
  if (r === 'non-fast-forward' || r === 'fetch first' || r === 'needs force') {
    return 'non-fast-forward'
  }
  if (r === 'already exists') return 'tag-exists'
  if (r.includes('hook declined')) return 'hook-declined'
  if (r === 'atomic push failed' || r === 'atomic transaction failed') return 'atomic-failed'
  if (r === 'refname conflict') return 'ref-conflict'
  if (r === 'incorrect old value provided' || r === 'reference does not exist') {
    return 'lock-failed'
  }
  const text = `${r}\n${d}`
  if (LOCK_FILE.test(text)) return 'other'
  if (/' exists; cannot create '/.test(text)) return 'ref-conflict'
  if (text.includes(' but expected ') || text.includes('unable to resolve reference')) {
    return 'lock-failed'
  }
  if (text.includes('reference already exists')) return 'already-exists'
  return 'other'
}

/** Read `git push --porcelain` output into per-ref results. */
function parsePushReport(stdout: string, stderr: string): PushReport {
  // Each dst's lock lines, in order: a remote with several push URLs prints
  // one per URL that rejected it.
  const details = new Map<string, string[]>()
  for (const m of stderr.matchAll(LOCK_DETAIL)) {
    const queue = details.get(m[2]!) ?? []
    queue.push(m[1]!)
    details.set(m[2]!, queue)
  }
  const refs: PushRefResult[] = []
  for (const line of stdout.split('\n')) {
    const m = PUSH_REF_LINE.exec(line.replace(/\r$/, ''))
    if (m === null) continue
    const [, flag, pair, status] = m as unknown as [string, PushFlag, string, string]
    // A ref name cannot hold `:`, so the first one splits the pair.
    const colon = pair.indexOf(':')
    const dst = pair.slice(colon + 1)
    // A summary never holds ` (`, so the first one opens the reason.
    const open = status.indexOf(' (')
    const hasReason = open >= 0 && status.endsWith(')')
    const rawReason = hasReason ? status.slice(open + 2, -1) : null
    const fields: PushRefFields = {
      src: pair.slice(0, colon),
      dst,
      summary: hasReason ? status.slice(0, open) : status,
      rawReason,
    }
    if (flag === '!') {
      const detail = details.get(dst)?.shift() ?? null
      refs.push({ ...fields, flag, rejection: pushRejection(rawReason, detail), detail })
    } else {
      refs.push({ ...fields, flag })
    }
  }
  return { refs, stderr }
}

/**
 * `git push --porcelain [--delete] [--atomic] [--force-with-lease…] <remote>
 * <refspec…>`, read into one result per ref. `{ delete: true }` deletes each
 * refspec on the remote instead.
 *
 * A rejected ref is a value, not a throw: check each ref's `flag`, or
 * whether any is `'!'`. git exits 1 when any ref is rejected, so exit 1 is
 * declared absent, and the parse throws unless a ref line says `!`. A local
 * pre-push hook decline and a refspec that matches nothing exit 1 with no
 * ref lines, so they throw. So does every transport failure (exit 128: an
 * unknown remote, auth, network, TLS), as the classified failure.
 *
 * Runs with `LC_ALL=C`, so the caller's locale does not change the reason
 * text. An empty refspec list throws a `TypeError`: git would push its
 * default set.
 */
export function push(
  remote: string,
  refspec: string | readonly string[],
  opts: PushOptions = {},
): GitVerb<PushReport> {
  const specs = typeof refspec === 'string' ? [refspec] : refspec
  if (specs.length === 0) throw new TypeError('typed-git: push: refspec list is empty')
  const argv = ['push', '--porcelain']
  if (opts.delete) argv.push('--delete')
  if (opts.atomic) argv.push('--atomic')
  argv.push(...forceWithLeaseArgs('push', opts.forceWithLease))
  argv.push(positional('push', 'remote', remote))
  for (const spec of specs) argv.push(positional('push', 'refspec', spec))
  return {
    argv,
    env: C_LOCALE,
    absent: [1],
    parse(r, ranArgv) {
      const report = parsePushReport(r.stdout, r.stderr)
      if (r.exitCode !== 0 && !report.refs.some((ref) => ref.flag === '!')) {
        throw new CommandFailed(ranArgv, r)
      }
      return report
    },
  }
}

/**
 * `git reset --hard <rev> --`. `--` so a rev that is also a path name, such
 * as a branch `next` beside a folder `next/`, is read as the rev.
 */
export function resetHard(rev: string): GitVerb<void> {
  return {
    argv: ['reset', '--hard', positional('resetHard', 'rev', rev), '--'],
    absent: NONE,
    parse: nothing,
  }
}

/**
 * `git reset --merge <rev> --`: what `merge --abort` does. The index and the
 * files that differ between it and `rev` go back to `rev`, unmerged entries
 * included, and a file with unstaged changes the reset need not touch keeps
 * them. git refuses, changing nothing, when a file it must reset has
 * unstaged changes. `--` as in {@link resetHard}.
 */
export function resetMerge(rev: string): GitVerb<void> {
  return {
    argv: ['reset', '--merge', positional('resetMerge', 'rev', rev), '--'],
    absent: NONE,
    parse: nothing,
  }
}

/** Options for {@link clean}. */
export interface CleanOptions {
  /** `-d` — also delete untracked directories. */
  directories?: boolean | undefined
  /** A second `-f`, so a nested repository (a populated submodule) is deleted too. */
  nested?: boolean | undefined
}

/**
 * `git clean -f`: delete untracked files, and untracked directories with
 * `{directories: true}`; `{nested: true}` also deletes untracked nested repositories.
 * Ignored files are kept.
 */
export function clean(opts: CleanOptions = {}): GitVerb<void> {
  const flags = `${opts.nested ? '-ff' : '-f'}${opts.directories ? 'd' : ''}`
  return { argv: ['clean', flags], absent: NONE, parse: nothing }
}

/** Delete a local branch (`-d`, or `-D` with `{force: true}`). */
export function deleteBranch(
  name: string,
  opts: { force?: boolean | undefined } = {},
): GitVerb<void> {
  return {
    argv: ['branch', opts.force ? '-D' : '-d', positional('deleteBranch', 'name', name)],
    absent: NONE,
    parse: nothing,
  }
}

/**
 * `git update-ref -d <ref> <expected>`: delete `ref` only while it still
 * points at `expected`, so a commit pushed after the caller looked is never
 * lost. Unlike `branch -d`, git does not refuse a branch checked out in a
 * worktree; the caller must rule that out. It also leaves the branch's
 * `branch.<name>.*` config section in place.
 */
export function deleteRef(ref: string, opts: { expected: string }): GitVerb<void> {
  return {
    argv: [
      'update-ref',
      '-d',
      positional('deleteRef', 'ref', ref),
      positional('deleteRef', 'expected', opts.expected),
    ],
    absent: NONE,
    parse: nothing,
  }
}

/** Options for {@link updateRef}. */
export interface UpdateRefOptions {
  /**
   * The sha `ref` must hold now, or `null` when `ref` must not exist yet.
   * Required: git checks it and moves the ref in one step, so a commit
   * another writer put on the ref after the caller looked is never lost.
   * It must be a full sha: a ref name here would resolve at the moment of
   * the check and always match.
   */
  oldSha: string | null
  /** `-m <reason>` — the message the reflog records for this update. */
  reason?: string | undefined
}

/**
 * `git update-ref [-m <reason>] <ref> <sha> <oldSha>`: point `ref` at `sha`,
 * only while `ref` still holds `oldSha` (`null`: only while it does not
 * exist). It writes no object and leaves the index and working tree alone.
 *
 * `ref` must be `HEAD` or a full name under `refs/`. git does not expand a
 * short name here: `update-ref main` would write a new top-level ref named
 * `main` beside `refs/heads/main`, so a name that is neither throws a
 * `TypeError` before git runs. `HEAD` on a branch moves that branch.
 *
 * When `ref` is not where `oldSha` says, git exits 128 and this throws,
 * like any other failure: `reference already exists`, `is at <sha> but
 * expected <oldSha>`, or `unable to resolve reference`. Re-read the ref with
 * `resolveRef` to decide whether to retry. git also refuses a `sha` that
 * names no object, a non-commit on a branch, and a malformed ref name.
 */
export function updateRef(ref: string, sha: string, opts: UpdateRefOptions): GitVerb<void> {
  const name = positional('updateRef', 'ref', ref)
  if (name !== 'HEAD' && !name.startsWith('refs/')) {
    throw new TypeError(
      `typed-git: updateRef: ref must be HEAD or start with "refs/" (got ${JSON.stringify(ref)})`,
    )
  }
  const argv = ['update-ref']
  if (opts.reason !== undefined) argv.push('-m', opts.reason)
  argv.push(name, positional('updateRef', 'sha', sha))
  if (opts.oldSha === null) {
    // An empty old value is git's "must not exist", in either hash format.
    argv.push('')
  } else if (opts.oldSha === undefined) {
    // Only reachable without types: report the missing option, not an invalid sha.
    throw new TypeError(
      'typed-git: updateRef: oldSha is required: the sha the ref holds now, or null for "must not exist"',
    )
  } else {
    const old = positional('updateRef', 'oldSha', opts.oldSha)
    if (!FULL_SHA.test(old)) {
      throw new TypeError(
        `typed-git: updateRef: oldSha must be a full sha, or null for "must not exist" (got ${JSON.stringify(old)})`,
      )
    }
    argv.push(old)
  }
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link worktreeAdd}. */
export interface WorktreeAddOptions {
  /** `-b <branch>` — create this branch at `startPoint`; git refuses if it exists. */
  branch?: string | undefined
  /**
   * `-B` rather than `-b`: create `branch`, or reset an existing one, at
   * `startPoint`. git still refuses a branch checked out in another
   * worktree. Without `branch` it throws a `TypeError`. The same shape as
   * {@link CheckoutOptions.resetBranch}.
   */
  resetBranch?: boolean | undefined
  /** The commit the new worktree (and branch) starts at; HEAD when omitted. */
  startPoint?: string | undefined
  /** `--detach` — check out `startPoint` with no branch. */
  detach?: boolean | undefined
  /**
   * The hooks directory for this one command: `-c core.hooksPath=<dir>`
   * before `worktree add`. `worktree add` runs the `post-checkout` hook, so
   * this picks which one runs, or none, with a directory that holds no
   * hooks (`hooksOffEnv` turns hooks off for every command instead). A
   * relative path is read from the new worktree, as git reads
   * `core.hooksPath` from where a hook runs; pass an absolute one.
   */
  hooksPath?: string | undefined
}

/**
 * `git [-c core.hooksPath=<dir>] worktree add [--detach] [-b|-B branch] <path> [startPoint]`.
 */
export function worktreeAdd(path: string, opts: WorktreeAddOptions = {}): GitVerb<void> {
  if (opts.resetBranch && opts.branch === undefined) {
    throw new TypeError('typed-git: worktreeAdd: resetBranch needs a branch')
  }
  const argv =
    opts.hooksPath === undefined
      ? ['worktree', 'add']
      : [...configPrefix([['core.hooksPath', opts.hooksPath]]), 'worktree', 'add']
  if (opts.detach) argv.push('--detach')
  // Guarded: worktree add hands the name to a child `git branch`, which would
  // read a leading-dash value such as `-M` as an option.
  if (opts.branch !== undefined) {
    argv.push(opts.resetBranch ? '-B' : '-b', positional('worktreeAdd', 'branch', opts.branch))
  }
  argv.push(positional('worktreeAdd', 'path', path))
  const start = optionalPositional('worktreeAdd', 'startPoint', opts.startPoint)
  if (start !== undefined) argv.push(start)
  return { argv, absent: NONE, parse: nothing }
}

/**
 * `git worktree remove [--force] <path>`. `force` removes a dirty worktree. A
 * locked one is not removed even with it: call {@link worktreeUnlock} first.
 */
export function worktreeRemove(
  path: string,
  opts: { force?: boolean | undefined } = {},
): GitVerb<void> {
  const argv = ['worktree', 'remove']
  if (opts.force) argv.push('--force')
  argv.push(positional('worktreeRemove', 'path', path))
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link worktreeMove}. */
export interface WorktreeMoveOptions {
  /**
   * `--force` — move onto a path still registered to a worktree whose folder
   * is gone. A dirty worktree moves without it. A locked one does not move
   * even with it: call {@link worktreeUnlock} first.
   */
  force?: boolean | undefined
}

/** `git worktree move [--force] <from> <to>`. */
export function worktreeMove(
  from: string,
  to: string,
  opts: WorktreeMoveOptions = {},
): GitVerb<void> {
  const argv = ['worktree', 'move']
  if (opts.force) argv.push('--force')
  argv.push(positional('worktreeMove', 'from', from), positional('worktreeMove', 'to', to))
  return { argv, absent: NONE, parse: nothing }
}

/** `git worktree unlock <path>`. */
export function worktreeUnlock(path: string): GitVerb<void> {
  return {
    argv: ['worktree', 'unlock', positional('worktreeUnlock', 'path', path)],
    absent: NONE,
    parse: nothing,
  }
}

/** Options for {@link worktreePrune}. */
export interface WorktreePruneOptions {
  /** `--dry-run`: report what would be pruned and remove nothing. */
  dryRun?: boolean | undefined
  /**
   * `--expire=<time>`: prune only records older than this (`'2.weeks.ago'`,
   * `'now'`, `'never'`). Omitted, a record is pruned whatever its age: only
   * `git gc` reads `gc.worktreePruneExpire`.
   */
  expire?: string | undefined
  /**
   * Fail on any output line that is not one of git's `Removing
   * worktrees/<name>: <reason>` lines, instead of skipping it. Both streams
   * are read, stdout first; blank lines are ignored. An unreadable line throws
   * the classified failure (`exit`, or a git kind its output shows), whose
   * `unreadable` is the first such line, so a caller can report it without
   * reading git's output again. Use it where acting on a partly understood
   * answer would be wrong, such as deciding what a prune would drop. Changes
   * no argument git sees.
   */
  strict?: boolean | undefined
}

/** One worktree record {@link worktreePrune} removed, or would remove. */
export interface PrunedWorktree {
  /** The record's name under `$GIT_COMMON_DIR/worktrees/`. */
  name: string
  /** git's reason, such as `gitdir file points to non-existent location`. */
  reason: string
}

const PRUNE_LINE = /^Removing worktrees\/(.+): (.+)$/

/**
 * `git worktree prune --verbose [--dry-run] [--expire=<time>]`: drop the
 * records of worktrees whose folder is gone, and return them. With `dryRun`
 * nothing is removed and the answer is what would be. git reports them on
 * stdout (git 2.34) or stderr (2.35 and later), and both are read, stdout
 * first; the verb runs with `LC_ALL=C` so the lines read the same in every
 * locale. A locked worktree is never pruned. Other lines are skipped, unless
 * `strict` is set: then the first non-blank line on either stream that is not
 * a `Removing worktrees/` line throws, named in the failure's `unreadable`.
 */
export function worktreePrune(opts: WorktreePruneOptions = {}): GitVerb<PrunedWorktree[]> {
  const argv = ['worktree', 'prune', '--verbose']
  if (opts.dryRun) argv.push('--dry-run')
  if (opts.expire !== undefined) {
    argv.push(`--expire=${positional('worktreePrune', 'expire', opts.expire)}`)
  }
  return {
    argv,
    env: C_LOCALE,
    absent: NONE,
    parse(r, ranArgv) {
      const out: PrunedWorktree[] = []
      for (const stream of [r.stdout, r.stderr]) {
        for (const raw of splitLines(stream)) {
          const line = raw.replace(/\r$/, '')
          const m = PRUNE_LINE.exec(line)
          if (m !== null) out.push({ name: m[1]!, reason: m[2]! })
          else if (opts.strict === true && line.trim() !== '') {
            throw new UnreadableLine(ranArgv, r, line)
          }
        }
      }
      return out
    },
  }
}

/**
 * `git submodule update --init --recursive --checkout`, with the `file` and `ext` transports
 * refused: check out every submodule, nested ones included, at the commit the checked-out tree pins, cloning those not yet initialised. A repository
 * with no submodules is exit 0 and no work.
 *
 * The URLs come from the tree's own `.gitmodules`, which a pull request's author controls, so
 * the `file` and `ext` transports are refused (a local path or a command as a "URL"). A
 * `GIT_ALLOW_PROTOCOL` in the environment still takes precedence over these. `--checkout` ignores a
 * `submodule.<name>.update` the tree's `.gitmodules` sets (`none`, `rebase`, `merge`, `!command`).
 */
export function submoduleUpdate(): GitVerb<void> {
  return {
    argv: [
      '-c',
      'protocol.file.allow=never',
      '-c',
      'protocol.ext.allow=never',
      'submodule',
      'update',
      '--init',
      '--recursive',
      '--checkout',
    ],
    absent: NONE,
    parse: nothing,
  }
}

/** `git remote add <name> <url>`. */
export function remoteAdd(name: string, url: string): GitVerb<void> {
  return {
    argv: [
      'remote',
      'add',
      positional('remoteAdd', 'name', name),
      positional('remoteAdd', 'url', url),
    ],
    absent: NONE,
    parse: nothing,
  }
}

/**
 * What {@link remoteSetHead} does to `refs/remotes/<remote>/HEAD`: point it
 * at `branch`, ask the remote which branch its HEAD names (`auto`), or delete
 * it. Exactly one; the types refuse a mix, and so does the verb at run time.
 */
export type RemoteSetHeadOptions =
  | { branch: string; auto?: undefined; delete?: undefined }
  | { auto: true; branch?: undefined; delete?: undefined }
  | { delete: true; branch?: undefined; auto?: undefined }

/**
 * `git remote set-head <remote> <branch> | --auto | --delete`: set or remove
 * the local `refs/remotes/<remote>/HEAD`, which {@link symbolicRef} reads.
 *
 * `absent: []`. A `branch` with no remote-tracking ref `<remote>/<branch>`
 * exits 1 and throws, and so does an unknown remote with `branch`. `auto` asks
 * the remote, so an unknown or unreachable one exits 128, and a remote whose
 * HEAD cannot be determined exits 1; both throw. `delete`
 * when the ref is not set exits 0 (measured on git 2.34).
 */
export function remoteSetHead(remote: string, opts: RemoteSetHeadOptions): GitVerb<void> {
  const given = [opts.branch !== undefined, opts.auto === true, opts.delete === true]
  if (given.filter(Boolean).length !== 1) {
    throw new TypeError('typed-git: remoteSetHead: pass exactly one of branch, auto, delete')
  }
  const argv = ['remote', 'set-head', positional('remoteSetHead', 'remote', remote)]
  if (opts.branch !== undefined) argv.push(positional('remoteSetHead', 'branch', opts.branch))
  else if (opts.auto) argv.push('--auto')
  else argv.push('--delete')
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link remoteSetBranches}. */
export interface RemoteSetBranchesOptions {
  /** `--add` — add to the tracked branches rather than replacing them. */
  add?: boolean | undefined
}

/**
 * `git remote set-branches [--add] <remote> <branch…>`: the branches a fetch
 * of `remote` tracks, written as its `remote.<remote>.fetch` refspecs. A
 * branch may be a glob.
 *
 * An empty `branches` throws a `TypeError`: git would exit 0 and clear every
 * fetch refspec of the remote. `absent: []` — an unknown remote exits 2 and throws.
 */
export function remoteSetBranches(
  remote: string,
  branches: string[],
  opts: RemoteSetBranchesOptions = {},
): GitVerb<void> {
  if (branches.length === 0) {
    throw new TypeError('typed-git: remoteSetBranches: branches is empty')
  }
  const argv = ['remote', 'set-branches']
  if (opts.add) argv.push('--add')
  argv.push(positional('remoteSetBranches', 'remote', remote))
  for (const b of branches) argv.push(positional('remoteSetBranches', 'branch', b))
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link gc}. */
export interface GcOptions {
  /**
   * `--auto` — do nothing unless git's thresholds say housekeeping is due.
   * With git's default `gc.autoDetach=true`, the work then runs in the
   * background after this call returns. A caller about to delete or reuse the
   * repository sets `env: { GIT_CONFIG_PARAMETERS: "'gc.autoDetach=false'" }`
   * or omits `auto`.
   */
  auto?: boolean | undefined
  /** `--aggressive` — optimize harder, at much more time. */
  aggressive?: boolean | undefined
  /**
   * `--prune=<date>` for a date string such as `'now'` or `'2.weeks.ago'`,
   * or `--no-prune` for `false`. Omitted means git's `gc.pruneExpire`. An
   * empty string throws a `TypeError`.
   */
  prune?: string | false | undefined
  /** `--quiet` — suppress the progress report. */
  quiet?: boolean | undefined
}

/** `git gc [--auto] [--aggressive] [--prune=<date> | --no-prune] [--quiet]`. */
export function gc(opts: GcOptions = {}): GitVerb<void> {
  const argv = ['gc']
  if (opts.auto) argv.push('--auto')
  if (opts.aggressive) argv.push('--aggressive')
  if (opts.prune === false) argv.push('--no-prune')
  else if (opts.prune !== undefined) {
    if (opts.prune === '') throw new TypeError('typed-git: gc: prune is empty')
    argv.push(`--prune=${opts.prune}`)
  }
  if (opts.quiet) argv.push('--quiet')
  return { argv, absent: NONE, parse: nothing }
}

// ── integration ─────────────────────────────────────────────────────────────
//
// `merge` and `rebase` are the verbs where a non-zero exit carries the answer:
// a conflict is the outcome a caller asked about, not a failure to report. So
// exit 1 is declared absent and the parse turns it into a `conflict` outcome.
//
// That is only safe because the parse looks past the exit code. Measured
// against git 2.50.1:
//
//   git merge, conflict                     1   (stdout carries the report)
//   git merge, unknown ref                  1   (stdout empty)
//   git merge, a hook refused the commit    1   (stdout may say "Auto-merging")
//   git merge, would overwrite local edits  2
//   git merge, merge already in progress    128
//   git merge, unrelated histories          128
//   git merge, outside a repository         128
//   git rebase, conflict                    1
//   git rebase --continue, still conflicted 1
//   git rebase --continue, next pick would
//     overwrite an untracked file           1   (stdout names the last commit)
//   git rebase --continue, a tracked file
//     has an unstaged change                1   ("You must edit all merge conflicts")
//   git rebase, index already unmerged      1   (stdout says "<path>: needs merge")
//   git rebase, unknown ref                 128
//   git rebase/merge --abort, none running  128
//
// An unknown ref exits 1 exactly like a conflict, so the exit code alone
// cannot tell them apart. What does is a line of git's conflict report on
// stdout (CONFLICT_REPORT). Output there without one is progress git printed
// before it failed for another reason.
//
// That check, `fastForward`, `alreadyUpToDate` and the conflict list read
// git's text. That text is translatable, so `merge`, `rebase` and
// `rebaseContinue` run with `LC_ALL=C`, and a caller's locale does not change
// an outcome. They run with `GIT_MERGE_VERBOSITY=2` too, git's default,
// because `merge.verbosity=0` can leave the report out.

/** How an integration attempt ended. */
export type IntegrationOutcome<Extra> =
  | ({ status: 'clean' } & Extra)
  /**
   * Conflicted. `conflicts` is a best-effort read of git's own report. It has
   * no parseable form for rename/rename or rename/delete, so it can be empty
   * on a real conflict. Ask
   * {@link lsFilesUnmerged} or `diffNameOnly({ diffFilter: "U" })` for the
   * authoritative list.
   *
   * `rerereReplayed` lists the paths git's rerere says it resolved from a
   * recorded resolution (`Resolved '<path>' using previous resolution.` on
   * stderr), in git's order; it is there only when there is one. Under
   * `rerere.autoUpdate=false` such a path is still unmerged in the index, so
   * this is the only positive word that rerere replayed it. A path holding a
   * newline is not listed.
   *
   * The list is git's words as printed, and git prints a path unquoted. So a
   * file whose name holds a newline, anywhere in the conflict, can put a line
   * for another path on stderr. Before acting on the list, check the
   * conflicted paths from a `-z` listing ({@link lsFilesUnmerged},
   * `diffNameOnly({ diffFilter: "U" })`) and ignore the list when any holds a
   * newline or a carriage return. For `rebaseContinue`, check the paths that
   * conflicted at the rebase's earlier stops too: `--continue` prints rerere's
   * `Recorded resolution for '<path>'.` for the stop before, whose paths no
   * longer conflict, before it stops again.
   */
  | { status: 'conflict'; conflicts: string[]; rerereReplayed?: string[] }

export type MergeOutcome = IntegrationOutcome<{
  fastForward: boolean
  alreadyUpToDate: boolean
}>

export type RebaseOutcome = IntegrationOutcome<{ alreadyUpToDate: boolean }>

/**
 * The child env of the integration verbs: English, and a merge prints its
 * conflicts whatever `merge.verbosity` says: git's default level. At 0 a
 * rebase of the apply backend stops on a conflict without a word of it.
 */
const INTEGRATION_ENV: Readonly<Record<string, string>> = Object.freeze({
  ...C_LOCALE,
  GIT_MERGE_VERBOSITY: '2',
})

/**
 * What git prints on stdout only when it stops on conflicts: each conflict's
 * own line, the last line of a stopped `merge`, and `rebase --continue`'s
 * lines for paths still unmerged. Near misses that are no sign of one: `Patch
 * failed at` follows any failure of the apply backend, `You must edit all
 * merge conflicts` alone any unstaged change, and a commit subject, which a
 * rebase prints, can end in `: needs merge`.
 */
const CONFLICT_REPORT =
  /(?:^|\n)(?:CONFLICT \(|Automatic merge failed)|: needs merge\r?\nYou must edit all merge conflicts/
/** The whole line: the apply backend prints commit subjects on stdout too. */
const REBASE_UP_TO_DATE = /(?:^|\n)(?:Current branch [^\n]+|HEAD) is up to date\.\r?(?:\n|$)/
/** `CONFLICT (content|add/add|…): Merge conflict in <path>` */
const CONFLICT_MERGE_IN = /^CONFLICT \([^)]*\): Merge conflict in (.+)$/
/** `CONFLICT (modify/delete): <path> deleted in <x> and modified in <y>…` */
const CONFLICT_MODIFY_DELETE = /^CONFLICT \(modify\/delete\): (.+?) deleted in .+? and modified in /

/** rerere's line for a path it resolved from a recorded resolution (`rerere.c`, `LC_ALL=C`). */
const RERERE_RESOLVED = /^Resolved '(.+)' using previous resolution\.$/

/** Paths rerere says it resolved from a recorded resolution, in its order, each once. */
function rerereReplayed(stderr: string): string[] {
  const seen = new Set<string>()
  for (const line of stderr.split('\n')) {
    const m = RERERE_RESOLVED.exec(line.replace(/\r$/, ''))
    if (m?.[1] !== undefined) seen.add(m[1])
  }
  return [...seen]
}

/** Paths git named in its own conflict report. Best effort — see the type. */
function conflictPaths(stdout: string): string[] {
  const seen = new Set<string>()
  for (const line of stdout.split('\n')) {
    const m = CONFLICT_MERGE_IN.exec(line) ?? CONFLICT_MODIFY_DELETE.exec(line)
    if (m?.[1] !== undefined) seen.add(m[1])
  }
  return [...seen]
}

/**
 * Read an exit-1 integration result: a conflict, or a refusal that must throw.
 *
 * stdout with no {@link CONFLICT_REPORT} means git stopped for another
 * reason — an unknown ref (nothing on stdout), or a hook that refused the
 * commit of a clean merge ("Auto-merging" lines alone). That is not an
 * answer, so it fails like any other broken invocation.
 */
function conflictOrThrow(
  argv: string[],
  r: CommandResult,
): { status: 'conflict'; conflicts: string[]; rerereReplayed?: string[] } {
  if (!CONFLICT_REPORT.test(r.stdout)) throw new CommandFailed(argv, r)
  const replayed = rerereReplayed(r.stderr)
  return {
    status: 'conflict',
    conflicts: conflictPaths(r.stdout),
    ...(replayed.length > 0 ? { rerereReplayed: replayed } : {}),
  }
}

/** Options for {@link merge}. */
export interface MergeOptions {
  /** `--no-ff` — always record a merge commit, even where a fast-forward fits. */
  noFf?: boolean | undefined
  /** `--no-commit` — merge the trees but leave the commit to the caller. */
  noCommit?: boolean | undefined
  /** `--ff-only` — refuse (exit 128) unless the merge is a fast-forward. */
  ffOnly?: boolean | undefined
  /** `-m` — the merge commit's message. */
  message?: string | undefined
}

/**
 * Merge `ref` into the current branch (`git merge --no-edit`).
 *
 * `--no-edit` is always passed: an editor prompt in a non-interactive caller
 * hangs.
 *
 * `absent: [1]` — a conflict is this verb's "asked and answered". See the
 * section note above for the measured codes and why the parse looks at
 * stdout rather than trusting the exit code alone.
 */
export function merge(ref: string, opts: MergeOptions = {}): GitVerb<MergeOutcome> {
  const argv = ['merge', '--no-edit']
  if (opts.noFf) argv.push('--no-ff')
  if (opts.noCommit) argv.push('--no-commit')
  if (opts.ffOnly) argv.push('--ff-only')
  if (opts.message !== undefined) argv.push('-m', opts.message)
  argv.push(positional('merge', 'ref', ref))
  const verb: GitVerb<MergeOutcome> = {
    argv,
    env: INTEGRATION_ENV,
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0) return conflictOrThrow(ranArgv, r)
      return {
        status: 'clean',
        fastForward: /^Fast-forward$/m.test(r.stdout),
        alreadyUpToDate: /^Already up[- ]to[- ]date\.?$/m.test(r.stdout),
      }
    },
  }
  return verb
}

/**
 * `git merge --abort`.
 *
 * `absent: []` — exit 128 means no merge was in progress, and a caller that
 * asked to abort one has been told something it did not know.
 */
export function mergeAbort(): GitVerb<void> {
  return { argv: ['merge', '--abort'], absent: NONE, parse: nothing }
}

/** Options for {@link rebase}. */
export interface RebaseOptions {
  /** `--autostash` — shelve and restore a dirty tree around the replay. */
  autostash?: boolean | undefined
  /**
   * `--onto <onto> <upstream>`: replay only the commits after `upstream`
   * (`upstream..HEAD`), not every commit `onto` lacks. Restacking a branch
   * whose base was rewritten needs it: pass the base's old head, so the old
   * base commits are left behind instead of replayed onto the new ones.
   */
  upstream?: string | undefined
  /**
   * `--fork-point`: take the branch's old base from the reflog of `onto`, so
   * commits the base held before it was rewritten are left behind. Where the
   * reflog lacks the old base (a fresh clone), git falls back to the merge
   * base, which is a plain `rebase`. `upstream` wins when both are set.
   */
  forkPoint?: boolean | undefined
}

/**
 * Replay the current branch onto `onto` (`git rebase`, or
 * `git rebase --onto <onto> <upstream>` with `upstream`).
 *
 * `absent: [1]` for the same reason as {@link merge}. An unknown ref exits
 * 128 here rather than 1, so this verb is the less ambiguous of the two —
 * the stdout check costs nothing and keeps the two parses identical.
 */
export function rebase(onto: string, opts: RebaseOptions = {}): GitVerb<RebaseOutcome> {
  const argv = ['rebase']
  if (opts.autostash) argv.push('--autostash')
  if (opts.upstream === undefined) {
    if (opts.forkPoint) argv.push('--fork-point')
    argv.push(positional('rebase', 'onto', onto))
  } else {
    argv.push(
      '--onto',
      positional('rebase', 'onto', onto),
      positional('rebase', 'upstream', opts.upstream),
    )
  }
  const verb: GitVerb<RebaseOutcome> = {
    argv,
    env: INTEGRATION_ENV,
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0) return conflictOrThrow(ranArgv, r)
      return {
        status: 'clean',
        alreadyUpToDate: REBASE_UP_TO_DATE.test(r.stdout),
      }
    },
  }
  return verb
}

/** `git rebase --abort`. `absent: []` — 128 means no rebase was running. */
export function rebaseAbort(): GitVerb<void> {
  return { argv: ['rebase', '--abort'], absent: NONE, parse: nothing }
}

/**
 * `git rebase --continue`, with the editor stubbed out.
 *
 * `-c core.editor=true` rather than an environment variable, so the argv alone
 * describes the whole command.
 *
 * `absent: [1]` — the replay can conflict again on the next commit, which is
 * an answer, not a failure. A stop that is not a conflict throws: an unstaged
 * change to a tracked file, an untracked file the next commit would overwrite,
 * or, with `rebase.backend=apply`, a resolution that leaves the commit empty.
 */
export function rebaseContinue(): GitVerb<RebaseOutcome> {
  const verb: GitVerb<RebaseOutcome> = {
    argv: ['-c', 'core.editor=true', 'rebase', '--continue'],
    env: INTEGRATION_ENV,
    absent: [1],
    parse(r, ranArgv) {
      if (r.exitCode !== 0) return conflictOrThrow(ranArgv, r)
      return { status: 'clean', alreadyUpToDate: false }
    },
  }
  return verb
}

/**
 * How a merge would end, computed without a working tree.
 *
 * `tree` is the merged tree git wrote to the object database — real enough to
 * hand to `commit-tree`, so a clean prediction is also the whole answer: a
 * caller that only needs the merge commit never checks anything out. On a
 * conflict the tree holds the conflict-marked blobs instead.
 */
export type MergeTreeOutcome =
  | { status: 'clean'; tree: string }
  /** Unlike {@link MergeOutcome}, `conflicts` is git's own list — see {@link mergeTree}. */
  | { status: 'conflict'; tree: string; conflicts: string[] }

/** Options for {@link mergeTree}. */
export interface MergeTreeOptions {
  /** `--merge-base=<ref>` — fix the base instead of letting git pick it. */
  mergeBase?: string | undefined
}

/**
 * `git merge-tree --write-tree`: what merging `theirs` into `ours` would do,
 * against the object database alone — no index, no checkout, no worktree.
 *
 * The cheaper counterpart of {@link merge}. Predicting every open PR's merge across a
 * 10,000-file monorepo costs seconds here; checking each one out to learn the
 * same thing costs minutes, and most of them turn out to merge cleanly.
 *
 * `-z` rather than the plain listing: otherwise git C-quotes any path that
 * needs it (`"w\303\251ird \"name\".txt"`), and a caller matching those
 * strings against real paths silently misses the files most worth attention.
 *
 * Unlike {@link merge}, the conflict list is authoritative — git names the
 * paths in a machine-readable section rather than in translatable prose — so
 * there is no need to follow up with {@link lsFilesUnmerged}.
 *
 * `absent: [1]`, with the same stdout check as the other integration verbs.
 * Measured against git 2.50.1:
 *
 *     clean                  0    `<tree>`
 *     conflict               1    `<tree>` then the conflicted paths
 *     unmergeable name       1    stdout empty
 *     unrelated histories    128
 *
 * A name git cannot merge exits 1 exactly like a conflict, so again only
 * stdout separates an answer from a refusal.
 *
 * Needs git 2.38, or 2.40 with `mergeBase` (the `merge-tree` rows in
 * `./features.ts`). There is no fallback: on an older git it throws the
 * `unsupported-git` failure without running git.
 */
export function mergeTree(
  ours: string,
  theirs: string,
  opts: MergeTreeOptions = {},
): GitVerb<MergeTreeOutcome> {
  const argv = ['merge-tree', '--write-tree', '--name-only', '-z']
  if (opts.mergeBase !== undefined) argv.push(`--merge-base=${opts.mergeBase}`)
  argv.push(positional('mergeTree', 'ours', ours), positional('mergeTree', 'theirs', theirs))
  return {
    argv,
    needs: opts.mergeBase === undefined ? 'merge-tree --write-tree' : 'merge-tree --merge-base',
    absent: [1],
    parse(r, ranArgv) {
      const fields = r.stdout.split('\x00')
      const tree = fields[0] ?? ''
      if (tree === '') throw new CommandFailed(ranArgv, r)
      if (r.exitCode === 0) return { status: 'clean', tree }
      // `<tree>\0<path>\0…\0\0<info records>` — the paths run to the first
      // empty field, which is what separates them from git's own commentary.
      const conflicts: string[] = []
      for (const field of fields.slice(1)) {
        if (field === '') break
        conflicts.push(field)
      }
      return { status: 'conflict', tree, conflicts }
    },
  }
}

// ── conflict inspection ─────────────────────────────────────────────────────

/** One `git ls-files -u` row — the same path appears once per present stage. */
export interface UnmergedEntry {
  mode: string
  sha: string
  /** 1 = merge base, 2 = ours, 3 = theirs. */
  stage: 1 | 2 | 3
  path: string
}

/** `<mode> <sha> <stage>\t<path>`. With `-z` a path may hold a newline or a carriage return. */
const UNMERGED_ROW = /^(\d+) ([0-9a-f]+) ([123])\t(.*)$/s

/**
 * `git ls-files -u`, parsed — the stage detail behind a conflict.
 *
 * Which stages are present is what distinguishes the conflict shapes: all of
 * 1/2/3 is both-modified, 1+3 is we-deleted, 1+2 is they-deleted, and 2+3
 * with no base is add/add. A resolver that treats every conflict as
 * both-modified will delete files.
 *
 * `absent: []` — a tree with nothing unmerged is exit 0 and empty stdout, so
 * `[]` means "no conflicts". Outside a repository git exits 128 and this
 * throws: a resolver that cannot read the index has not "found no conflicts".
 *
 * For the paths alone, `diffNameOnly({ diffFilter: "U" })` is cheaper.
 */
export function lsFilesUnmerged(): GitVerb<UnmergedEntry[]> {
  return {
    argv: ['ls-files', '-u', '-z'],
    absent: NONE,
    parse(r) {
      const rows: UnmergedEntry[] = []
      for (const chunk of r.stdout.split('\x00')) {
        const m = UNMERGED_ROW.exec(chunk)
        if (m === null) continue
        rows.push({
          mode: m[1]!,
          sha: m[2]!,
          stage: Number(m[3]) as 1 | 2 | 3,
          path: m[4]!,
        })
      }
      return rows
    },
  }
}

// ── checkout ────────────────────────────────────────────────────────────────

/** Which side of a conflict to take wholesale. */
export type ConflictSide = 'ours' | 'theirs'

/**
 * `git checkout --ours|--theirs -- <paths>` — resolve paths to one side.
 *
 * `absent: []` — a checkout that did not happen is not an answer. Both
 * clients return without running git when `paths` is empty.
 *
 * Note one trap in git here: on a path that is not conflicted this exits 0 and
 * does nothing. There is no error to catch, so a caller working from an old
 * conflict list silently resolves nothing. Take the path list from
 * {@link lsFilesUnmerged} just before this call, not from an earlier one.
 */
export function checkoutSide(side: ConflictSide, paths: string[]): GitVerb<void> {
  return {
    argv: ['checkout', `--${side}`, '--', ...paths],
    absent: NONE,
    parse: nothing,
  }
}

/** Options for {@link checkout}. */
export interface CheckoutOptions {
  /** Create (or with `resetBranch`, repoint) this branch at `ref`. */
  branch?: string | undefined
  /**
   * `-B` rather than `-b`: point an existing branch at `ref` instead of
   * failing because it exists. What reusing one worktree across many branches
   * needs.
   */
  resetBranch?: boolean | undefined
  /** `--force` — discard local modifications rather than refusing. */
  force?: boolean | undefined
  /**
   * `--no-track` — write no `branch.<branch>.remote` and `.merge` for the
   * branch `branch` creates, which git otherwise writes when `ref` is a
   * remote-tracking branch (or any branch, under `branch.autoSetupMerge=always`).
   * Only with `branch`.
   */
  noTrack?: boolean | undefined
}

/**
 * `git checkout [--force] [-b|-B <branch> [--no-track]] <ref> --`.
 *
 * The `--` makes `ref` a revision only. Without it, a name that is no ref but
 * matches a file in the work tree restores that file from the index,
 * discarding its changes, and exits 0; with it, git refuses the name as an
 * invalid reference.
 *
 * `absent: []` — an unknown ref exits 1 here, and a checkout that did not
 * happen leaves the caller on a branch it does not expect. That is a failure,
 * not an absence.
 */
export function checkout(ref: string, opts: CheckoutOptions = {}): GitVerb<void> {
  const argv = ['checkout']
  if (opts.force) argv.push('--force')
  if (opts.branch !== undefined) {
    argv.push(opts.resetBranch ? '-B' : '-b', positional('checkout', 'branch', opts.branch))
    if (opts.noTrack) argv.push('--no-track')
  }
  argv.push(positional('checkout', 'ref', ref), '--')
  return { argv, absent: NONE, parse: nothing }
}

// ── revert and restore ──────────────────────────────────────────────────────

/** Options for {@link revert}. */
export interface RevertOptions {
  /**
   * `--no-commit`: apply the inverse change to the index and the working
   * tree and stop, so the caller commits it, or a part of it, itself.
   */
  noCommit?: boolean | undefined
  /** `-m <n>`: for a merge commit, the parent (from 1) to revert to. */
  mainline?: number | undefined
}

/**
 * `git revert --no-edit [--no-commit] [-m <n>] <rev>`.
 *
 * `--no-edit` is always passed, so no editor opens. No `--` follows the rev:
 * `revert` reads its arguments as revisions only. A conflict exits 1 and
 * throws, leaving the revert in progress (`repoState().reverting`); call
 * {@link revertAbort} or {@link revertQuit}.
 */
export function revert(rev: string, opts: RevertOptions = {}): GitVerb<void> {
  const argv = ['revert', '--no-edit']
  if (opts.noCommit) argv.push('--no-commit')
  if (opts.mainline !== undefined) {
    if (!Number.isInteger(opts.mainline) || opts.mainline < 1) {
      throw new RangeError(
        `typed-git: revert: mainline must be a positive integer (got ${opts.mainline})`,
      )
    }
    argv.push('-m', String(opts.mainline))
  }
  argv.push(positional('revert', 'rev', rev))
  return { argv, absent: NONE, parse: nothing }
}

/** `git revert --abort`: undo a stopped revert, back to where it started. */
export function revertAbort(): GitVerb<void> {
  return { argv: ['revert', '--abort'], absent: NONE, parse: nothing }
}

/**
 * `git revert --quit`: forget a stopped revert and leave the index and the
 * working tree as they are.
 */
export function revertQuit(): GitVerb<void> {
  return { argv: ['revert', '--quit'], absent: NONE, parse: nothing }
}

/** Options for {@link restore}. */
export interface RestoreOptions {
  /** `--source=<tree-ish>`: restore from this revision. git's default is the index, or HEAD with `staged`. */
  source?: string | undefined
  /** `--staged`: restore the index. */
  staged?: boolean | undefined
  /** `--worktree`: restore the working tree. git's default when `staged` is not set. */
  worktree?: boolean | undefined
}

/**
 * `git restore [--source=<rev>] [--staged] [--worktree] -- <paths>`. An empty
 * `paths` throws a `TypeError`: git refuses a restore with no path.
 */
export function restore(paths: readonly string[], opts: RestoreOptions = {}): GitVerb<void> {
  if (paths.length === 0) throw new TypeError('typed-git: restore: paths must not be empty')
  const argv = ['restore']
  if (opts.source !== undefined) {
    argv.push(`--source=${positional('restore', 'source', opts.source)}`)
  }
  if (opts.staged) argv.push('--staged')
  if (opts.worktree) argv.push('--worktree')
  argv.push('--', ...paths)
  return { argv, absent: NONE, parse: nothing }
}

// ── history and objects ─────────────────────────────────────────────────────

/**
 * The paths one commit changed, repository-relative (`git diff-tree -r -z
 * --no-commit-id --root --no-renames --ignore-submodules=none --name-only
 * <rev> --`).
 *
 * `--root` lists a root commit's files; `--no-renames` lists both paths of a
 * rename; `--ignore-submodules=none` lists a submodule commit even when
 * `submodule.<name>.ignore` or `diff.ignoreSubmodules` says `all`. The
 * NUL-split fields are kept whole, so a path that starts or ends with a space
 * is returned as it is. A merge commit lists nothing, as
 * `diff-tree` with one rev does. A rev that does not resolve throws.
 */
export function commitPaths(rev: string): GitVerb<string[]> {
  return {
    argv: [
      'diff-tree',
      '-r',
      '-z',
      '--no-commit-id',
      '--root',
      '--no-renames',
      '--ignore-submodules=none',
      '--name-only',
      positional('commitPaths', 'rev', rev),
      '--',
    ],
    absent: NONE,
    parse: nulFields,
  }
}

/** Options for {@link shortSha}. */
export interface ShortShaOptions {
  /** `--short=<n>`: at least this many hex digits (4 to the full length). git's default follows `core.abbrev`. */
  length?: number | undefined
}

/**
 * The abbreviated object name git would print for `rev`
 * (`git rev-parse --verify --quiet --short[=<n>] <rev>`): long enough to be
 * unique in this repository. `null` when `rev` does not resolve (exit 1).
 */
export function shortSha(rev: string, opts: ShortShaOptions = {}): GitVerb<string | null> {
  const argv = ['rev-parse', '--verify', '--quiet']
  if (opts.length === undefined) argv.push('--short')
  else {
    if (!Number.isInteger(opts.length) || opts.length < 4) {
      throw new RangeError(
        `typed-git: shortSha: length must be an integer of at least 4 (got ${opts.length})`,
      )
    }
    argv.push(`--short=${opts.length}`)
  }
  argv.push(positional('shortSha', 'rev', rev))
  return { argv, absent: [1], parse: trimmedOrNull }
}

/** The {@link LogOptions} keys {@link logOneline} decides itself, refused when set. */
const ONELINE_OWN = [
  'format',
  'nameStatus',
  'numstat',
  'patch',
  'context',
  'relative',
] as const satisfies readonly (keyof LogOptions)[]

/**
 * Options for {@link logOneline}: {@link log}'s revision, path and limit
 * options, without the output shape (`format`, `nameStatus`, `numstat`) or
 * a patch (`patch`, `context`, `relative`), whose diff text would land among
 * the `<sha> <subject>` lines.
 */
export type LogOnelineOptions = Omit<LogOptions, (typeof ONELINE_OWN)[number]>

/**
 * `<short sha> <subject>` lines, newest first
 * (`git log --no-show-signature --format=tformat:%h %s … --`), as
 * `log --oneline` prints them without decorations, so `log.decorate` cannot
 * add ref names. Takes
 * {@link log}'s revision, path and limit options; one of the output or patch
 * options its type leaves out, set by a caller without the types, throws a
 * `TypeError`.
 */
export function logOneline(opts: LogOnelineOptions = {}): GitVerb<string[]> {
  const set = opts as Partial<Record<(typeof ONELINE_OWN)[number], unknown>>
  if (ONELINE_OWN.some((k) => set[k] !== undefined && set[k] !== false)) {
    const named = `${ONELINE_OWN.slice(0, -1).join(', ')} or ${ONELINE_OWN.at(-1)}`
    throw new TypeError(`typed-git: logOneline: takes no ${named}`)
  }
  const { argv, env, absent } = log({ ...opts, format: 'tformat:%h %s' })
  const verb: GitVerb<string[]> = { argv, absent, parse: lines }
  if (env !== undefined) verb.env = env
  return verb
}

/**
 * The argv that reads `path`'s bytes at `rev`
 * (`git cat-file blob <rev>:<path>`). The path is from the repository root,
 * as in `git show <rev>:<path>`; prefix it with `./` for one relative to the
 * cwd. `cat-file blob` applies no textconv and no filter, so the bytes are
 * the blob's. Shared by `Git.fileBytesAt` and `AsyncGit.fileBytesAt`, which
 * run it on the bytes runner.
 */
export function fileBytesAtArgv(rev: string, path: string): string[] {
  return ['cat-file', 'blob', `${positional('fileBytesAt', 'rev', rev)}:${path}`]
}

/**
 * {@link fileBytesAtArgv}'s result: the bytes, or `null` when the rev does
 * not resolve, the path is not in it, or it is not a file (exit 128).
 * Anything else throws the classified failure.
 */
export function fileBytesAtResult(result: CommandResult<Buffer>, argv: string[]): Buffer | null {
  if (result.exitCode === 128 && result.neverExited !== true) return null
  return gateBytes(result, argv).stdout
}

// ── composed operations ─────────────────────────────────────────────────────

/** Where the current branch pushes and pulls: `branch.<name>.remote` and `.merge`. */
export interface Upstream {
  /** The remote's name (`origin`), or `.` for a local branch upstream. */
  remote: string
  /** The full ref on the remote (`refs/heads/main`). */
  merge: string
}

/** {@link Git.cachedCheckout}'s answer. */
export interface CachedCheckout {
  /** The full sha HEAD is at afterwards. */
  sha: string
  /** True when this call cloned; false when it refreshed a clone already there. */
  cloned: boolean
}

/**
 * True when `error` is a git that ran and refused (kind `exit`), the one
 * failure the cache helpers retry another way. A transport, timeout or
 * install failure would fail the second way too, so it is not retried.
 */
export function refused(error: unknown): boolean {
  return thrownGitFailure(error)?.kind === 'exit'
}

/**
 * The checked name of a worktree folder for {@link Git.worktreeCreate}: one
 * path segment.
 */
export function worktreeId(id: string): string {
  if (id === '' || id === '.' || id === '..' || /[/\\]/.test(id)) {
    throw new TypeError(
      `typed-git: worktreeCreate: id must be one folder name (got ${JSON.stringify(id)})`,
    )
  }
  return id
}

/**
 * Throw a classified `exit` failure for a repository in a state a composite
 * cannot work in: from `argv`, the read that found it, with `message` as its
 * stderr. A HEAD that names no commit after a commit or a checkout throws it,
 * and so does {@link refuseStaged}. The Rust twin's `state_failure`.
 */
export function stateFailure(argv: string[], message: string): never {
  throw gitFailureError(
    new CommandFailed(argv, { exitCode: 1, stdout: '', stderr: `${message}\n` }),
  )
}

/**
 * Whether a failed `git revert --no-commit` left the tree changed: a conflict
 * (exit 1) applies what it can and stops. Every other refusal (local changes
 * it would overwrite, a rev that does not resolve, a merge without a
 * mainline) exits 128 before it changes anything, so there is nothing to roll
 * back, and rolling back could drop the user's own edits. `revertOnly`
 * refuses an operation already under way itself, before git runs.
 */
export function revertLeftChanges(error: unknown): boolean {
  return thrownGitFailure(error)?.exitCode === 1
}

/**
 * The marker files of an operation git stopped part-way, which `revertOnly`
 * refuses to start over: a merge, a cherry-pick, a revert, a rebase or
 * `git am` (both under `rebase-apply`), and the sequencer of a multi-commit
 * cherry-pick or revert. Its rollback would otherwise commit a merge, take a
 * cherry-pick's author, or delete the sequencer with `revert --quit`.
 */
export const REVERT_ONLY_MARKERS = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
] as const

/**
 * The staged check `revertOnly` makes before and after its revert: a staged
 * submodule commit and an intent-to-add entry count, so neither is folded
 * into its commit or left out of its rollback.
 */
export const REVERT_ONLY_INDEX: HasStagedChangesOptions = { allSubmodules: true, intentToAdd: true }

/**
 * The first of {@link REVERT_ONLY_MARKERS} that exists, given whether each
 * does, in order (`present[i]` for `REVERT_ONLY_MARKERS[i]`); `undefined` when
 * none does, so no operation is under way.
 */
export function underWayMarker(
  present: readonly boolean[],
): (typeof REVERT_ONLY_MARKERS)[number] | undefined {
  const at = present.indexOf(true)
  return at === -1 ? undefined : REVERT_ONLY_MARKERS[at]
}

/**
 * Throw `revertOnly`'s refusal of an operation under way, named by its
 * marker, one of {@link REVERT_ONLY_MARKERS}. An `exit` failure from `argv`,
 * the `rev-parse --git-path` that found it. The Rust twin's `revert_only`
 * fails with the same message under its own name.
 */
export function refuseUnderWay(argv: string[], marker: string): never {
  return stateFailure(
    argv,
    `typed-git: revertOnly: ${marker} exists: a merge, cherry-pick, revert, rebase or am is under way; finish or abort it first`,
  )
}

/**
 * Throw `revertOnly`'s refusal of an index that holds staged changes, an
 * intent-to-add entry or a submodule commit included: a rollback would drop
 * them, and a clean revert would fold them into its commit. An `exit` failure
 * from `argv`, the `diff --cached --quiet` that found them, as
 * {@link stateFailure} throws. The Rust twin's `revert_only` fails with the
 * same message under its own name (`typed-git: revert_only: …`).
 */
export function refuseStaged(argv: string[]): never {
  return stateFailure(
    argv,
    'typed-git: revertOnly: changes are staged; commit or unstage them first',
  )
}

/**
 * One step of `revertOnly` that failed, for its rollback report: the command
 * and its message, as {@link describeGitFailure} gives them, then its real
 * exit code unless the message is that code already (`git commit: exit 1`
 * for a hook that printed nothing).
 */
function failedStep(failure: GitFailure): string {
  const line = describeGitFailure(failure)
  const code = failure.exitCode
  return code === null || failure.message === `exit ${code}` ? line : `${line} (exit ${code})`
}

/**
 * Throw `revertOnly`'s report of a rollback that failed: `reset --merge HEAD`
 * failed with `rollback`, so `revert --quit` was not run and the revert is
 * left for `git revert --abort`. That reruns the same reset, so the files the
 * reset names, such as one a pre-commit hook edited, must be restored first
 * (`git restore <path>`); `git stash` would clear the revert, and the abort
 * would then fail. The failure thrown is `rollback` itself, with its own
 * argv, kind and exit code, and a message that names both steps: `original`,
 * the failure that called for the rollback, and the reset. The Rust twin's
 * `roll_back_revert`.
 */
export function rollbackFailed(original: unknown, rollback: GitFailure): never {
  const failed = thrownGitFailure(original)
  const first = failed === null ? String(original) : failedStep(failed)
  const failure: GitFailure = {
    ...rollback,
    message: `typed-git: revertOnly: ${first}; the rollback failed too: ${failedStep(rollback)}, so the revert is left in place: restore the files it names (git restore <path>), then run git revert --abort`,
  }
  const thrown = new FailureError(failure)
  thrown.message = describeGitFailure(failure)
  throw thrown
}

/** The call options with `GIT_LITERAL_PATHSPECS=1` added, so a path is never read as a glob. */
export function literalPathspecs<O extends { env?: GitEnv | undefined }>(opts: O): O {
  return { ...opts, env: { ...opts.env, GIT_LITERAL_PATHSPECS: '1' } }
}

// ── objects, config, worktrees, history and remotes ─────────────────────────

/** The empty tree's id in a SHA-1 repository. */
export const EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The empty tree's id in a SHA-256 repository. */
export const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'

/** A repository's object format, as `rev-parse --show-object-format` names it. */
export type ObjectFormat = 'sha1' | 'sha256'

/**
 * The empty tree's id for `format`: the tree to diff against for "everything
 * added", which exists in every repository without being written. Ask the
 * repository's format with {@link objectFormat}.
 */
export function emptyTreeId(format: ObjectFormat): string {
  if (format === 'sha1') return EMPTY_TREE_SHA1
  if (format === 'sha256') return EMPTY_TREE_SHA256
  throw new TypeError(
    `typed-git: emptyTreeId: format must be sha1 or sha256 (got ${JSON.stringify(format)})`,
  )
}

/** The repository's object format (`git rev-parse --show-object-format`). Throws outside a repository. */
export function objectFormat(): GitVerb<ObjectFormat> {
  return {
    argv: ['rev-parse', '--show-object-format'],
    absent: NONE,
    parse(r, ranArgv) {
      const format = r.stdout.trim()
      if (format !== 'sha1' && format !== 'sha256') throw new CommandFailed(ranArgv, r)
      return format
    },
  }
}

/** Options for {@link hashObjectFile}. */
export interface HashObjectFileOptions extends HashObjectOptions {
  /**
   * `--no-filters`: hash the file's bytes as they are. Without it git first
   * applies what `git add` would: the clean filters and end-of-line
   * conversion its attributes and `core.autocrlf` select for that path.
   */
  noFilters?: boolean | undefined
}

/**
 * The object id of the file at `path` (`git hash-object [-t <type>] [-w]
 * [--no-filters] -- <path>`), read from disk, so binary content arrives
 * whole. A relative path is read from the cwd. With `write`, the object is
 * also stored. A missing file throws.
 */
export function hashObjectFile(path: string, opts: HashObjectFileOptions = {}): GitVerb<string> {
  const argv = ['hash-object', ...objectTypeArgs('hashObjectFile', opts.type)]
  if (opts.write) argv.push('-w')
  if (opts.noFilters) argv.push('--no-filters')
  argv.push('--', path)
  return { argv, absent: NONE, parse: shaReply }
}

/** `git config [--<scope>] --add <key> <value>`: add a value, keeping the key's others. */
export function configAdd(key: string, value: string, opts: ConfigSetOptions = {}): GitVerb<void> {
  const argv = ['config']
  if (opts.scope !== undefined) argv.push(`--${opts.scope}`)
  argv.push('--add', configKey('configAdd', key), value)
  return { argv, absent: NONE, parse: nothing }
}

/** One entry of {@link configGetRegexp}. */
export interface ConfigEntry {
  /** The key, lowercased in its section and name as git reports it (`remote.origin.url`). */
  key: string
  /** The value verbatim; `null` for a key written with no `=`, which git reads as true. */
  value: string | null
}

/**
 * Every key matching `pattern` with each of its values
 * (`git config [--<scope>] --get-regexp -z <pattern>`), in the order git reads
 * them. `pattern` is a regular expression matched against the whole key name,
 * lowercased (`^remote\..*\.url$`). `[]` when nothing matches (exit 1).
 */
export function configGetRegexp(
  pattern: string,
  opts: ConfigGetOptions = {},
): GitVerb<ConfigEntry[]> {
  return {
    argv: configRead(
      ['--get-regexp', '-z'],
      positional('configGetRegexp', 'pattern', pattern),
      opts,
    ),
    absent: [1],
    parse(r) {
      if (r.exitCode !== 0) return []
      const out: ConfigEntry[] = []
      for (const record of r.stdout.split('\x00').slice(0, -1)) {
        const nl = record.indexOf('\n')
        out.push(
          nl < 0
            ? { key: record, value: null }
            : { key: record.slice(0, nl), value: record.slice(nl + 1) },
        )
      }
      return out
    },
  }
}

/**
 * Remove every value of `key` (`git config [--<scope>] --unset-all <key>`).
 * `true` when something was removed, `false` when the key was not set (exit 5).
 */
export function configUnsetAll(key: string, opts: ConfigSetOptions = {}): GitVerb<boolean> {
  const argv = ['config']
  if (opts.scope !== undefined) argv.push(`--${opts.scope}`)
  argv.push('--unset-all', configKey('configUnsetAll', key))
  return { argv, absent: [5], parse: (r) => r.exitCode === 0 }
}

/** Options for {@link worktreeLock}. */
export interface WorktreeLockOptions {
  /** `--reason=<text>`: why, as `worktrees()` reports it in `lockReason`. */
  reason?: string | undefined
}

/**
 * `git worktree lock [--reason=<text>] <path>`: keep the worktree from being
 * pruned, moved or removed. A worktree already locked throws.
 */
export function worktreeLock(path: string, opts: WorktreeLockOptions = {}): GitVerb<void> {
  const argv = ['worktree', 'lock']
  if (opts.reason !== undefined) argv.push(`--reason=${opts.reason}`)
  argv.push(positional('worktreeLock', 'path', path))
  return { argv, absent: NONE, parse: nothing }
}

/**
 * How many commits the selection walks (`git rev-list --count <revs> --
 * [paths]`). Needs `rev`, `range` or a ref set in `refSets`; without any it
 * throws a `TypeError`. `refSets` add starting points; `notRefs` and
 * `notRefSets` exclude, as for {@link log}. `HEAD --branches --not
 * --remotes` (the commits on HEAD or a local branch that no remote-tracking
 * ref has) is `{ rev: 'HEAD', refSets: { branches: true }, notRefSets: {
 * remotes: true } }`.
 */
export function revListCount(opts: RevSelection): GitVerb<number> {
  const revs = logRevs('revListCount', opts)
  if (
    opts.rev === undefined &&
    opts.range === undefined &&
    refSetArgs('revListCount', 'refSets', opts.refSets ?? {}).length === 0
  ) {
    throw new TypeError('typed-git: revListCount: needs rev, range or refSets')
  }
  const argv = ['rev-list', '--count']
  pushRevsAndPaths(argv, revs, opts.paths)
  return {
    argv,
    absent: NONE,
    parse(r, ranArgv) {
      const out = r.stdout.trim()
      const n = Number(out)
      if (!DIGITS.test(out) || !Number.isSafeInteger(n)) throw new CommandFailed(ranArgv, r)
      return n
    },
  }
}

/** One reflog entry. */
export interface ReflogEntry {
  /** The commit the ref moved to. */
  sha: string
  /** The entry's name, `HEAD@{0}`, newest first. */
  selector: string
  /** What moved it: `commit: fix typo`, `checkout: moving from main to x`. */
  message: string
}

/** Options for {@link reflog}. */
export interface ReflogOptions {
  /** `--max-count=<n>`: the newest `n` entries. Not a non-negative integer throws a `TypeError`. */
  maxCount?: number | undefined
}

/**
 * The reflog of `ref`, newest first
 * (`git log --no-show-signature -g -z --format=%H%x1f%gD%x1f%gs
 * [--max-count=<n>] <ref> --`).
 * A ref with no reflog is `[]`; a ref that does not exist, HEAD on an unborn
 * branch included, throws.
 */
export function reflog(ref: string = 'HEAD', opts: ReflogOptions = {}): GitVerb<ReflogEntry[]> {
  const argv = ['log', NO_SHOW_SIGNATURE, '-g', '-z', '--format=%H%x1f%gD%x1f%gs']
  if (opts.maxCount !== undefined) argv.push(maxCountArg('reflog', opts.maxCount))
  argv.push(positional('reflog', 'ref', ref), '--')
  return {
    argv,
    absent: NONE,
    parse(r) {
      const out: ReflogEntry[] = []
      for (const record of r.stdout.split('\x00')) {
        if (record === '') continue
        const [sha, selector, ...message] = record.split('\x1f')
        out.push({ sha: sha!, selector: selector ?? '', message: message.join('\x1f') })
      }
      return out
    },
  }
}

/** Options for {@link checkoutIndex}. */
export interface CheckoutIndexOptions {
  /** `-a`: every file in the index. Not with paths. */
  all?: boolean | undefined
  /**
   * `--prefix=<string>`: write each file to `<prefix><path>`. A prefix ending
   * in `/` is a folder, created as needed; one without is glued to the name.
   */
  prefix?: string | undefined
  /**
   * `-f`: overwrite files that exist. Without it a file that exists and
   * differs from the index throws; one that matches is left as it is.
   */
  force?: boolean | undefined
}

/**
 * Write files from the index to the work tree, or under `prefix`
 * (`git checkout-index [-f] [--prefix=<p>] (-a | -- <paths>)`). Give paths or
 * `all`, not both and not neither (a `TypeError`). A path not in the index,
 * or a file that exists and differs from the index without `force`, throws.
 */
export function checkoutIndex(
  paths: readonly string[] = [],
  opts: CheckoutIndexOptions = {},
): GitVerb<void> {
  if ((opts.all === true) === paths.length > 0) {
    throw new TypeError('typed-git: checkoutIndex: give paths or all, not both or neither')
  }
  const argv = ['checkout-index']
  if (opts.force) argv.push('-f')
  if (opts.prefix !== undefined) argv.push(`--prefix=${opts.prefix}`)
  if (opts.all) argv.push('-a')
  else argv.push('--', ...paths)
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link pull}. */
export interface PullOptions {
  /** `--ff-only`: refuse unless HEAD can fast-forward. */
  ffOnly?: boolean | undefined
  /** `--no-ff`: make a merge commit even when a fast-forward would do. */
  noFf?: boolean | undefined
  /**
   * `--rebase` (true) or `--no-rebase` (false). Omitted, `pull.rebase` and
   * `pull.ff` decide, and a git from 2.33 refuses a pull of a branch that
   * has diverged when neither is set.
   */
  rebase?: boolean | undefined
  /** `--autostash`: stash local changes first and reapply them after. */
  autostash?: boolean | undefined
  /** `--quiet`. */
  quiet?: boolean | undefined
}

/**
 * `git pull --no-edit [--ff-only] [--no-ff] [--rebase|--no-rebase]
 * [--autostash] [--quiet] [<remote> [<refspec>…]]`. No editor opens. Without
 * `remote` the branch's upstream is pulled. A conflict, a refused
 * fast-forward or a transport error throws; a merge stopped on a conflict is
 * left for the caller ({@link Git.repoState}).
 */
export function pull(
  remote?: string | undefined,
  refspec?: string | readonly string[] | undefined,
  opts: PullOptions = {},
): GitVerb<void> {
  if (refspec !== undefined && remote === undefined) {
    throw new TypeError('typed-git: pull: a refspec needs a remote')
  }
  const argv = ['pull', '--no-edit']
  if (opts.ffOnly) argv.push('--ff-only')
  if (opts.noFf) argv.push('--no-ff')
  if (opts.rebase !== undefined) argv.push(opts.rebase ? '--rebase' : '--no-rebase')
  if (opts.autostash) argv.push('--autostash')
  if (opts.quiet) argv.push('--quiet')
  const r = optionalPositional('pull', 'remote', remote)
  if (r !== undefined) argv.push(r)
  for (const spec of typeof refspec === 'string' ? [refspec] : (refspec ?? [])) {
    argv.push(positional('pull', 'refspec', spec))
  }
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link maintenanceRun}. */
export interface MaintenanceRunOptions {
  /**
   * `--task=<task>` for each: `gc`, `commit-graph`, `prefetch`,
   * `loose-objects`, `incremental-repack`, `pack-refs`. Omitted, git runs the
   * tasks `maintenance.<task>.enabled` turns on (`gc` by default).
   */
  tasks?: readonly string[] | undefined
  /** `--auto`: run only the tasks whose thresholds say they are due. */
  auto?: boolean | undefined
  /** `--quiet`. */
  quiet?: boolean | undefined
}

/** `git maintenance run [--auto] [--quiet] [--task=<task>…]`. An unknown task throws. */
export function maintenanceRun(opts: MaintenanceRunOptions = {}): GitVerb<void> {
  const argv = ['maintenance', 'run']
  if (opts.auto) argv.push('--auto')
  if (opts.quiet) argv.push('--quiet')
  for (const task of opts.tasks ?? []) {
    argv.push(`--task=${positional('maintenanceRun', 'tasks', task)}`)
  }
  return { argv, absent: NONE, parse: nothing }
}

/** Options for {@link submoduleSync}. */
export interface SubmoduleSyncOptions {
  /** `--recursive`: nested submodules too. */
  recursive?: boolean | undefined
  /** `--quiet`. */
  quiet?: boolean | undefined
  /** Only these submodules, passed after `--`. */
  paths?: string[] | undefined
}

/**
 * `git submodule sync [--recursive] [--quiet] [-- <paths>]`: copy each
 * submodule's URL from `.gitmodules` into the repository's config and the
 * submodule's `origin`, after `.gitmodules` changed it.
 */
export function submoduleSync(opts: SubmoduleSyncOptions = {}): GitVerb<void> {
  const argv = ['submodule', 'sync']
  if (opts.recursive) argv.push('--recursive')
  if (opts.quiet) argv.push('--quiet')
  if (opts.paths !== undefined && opts.paths.length > 0) argv.push('--', ...opts.paths)
  return { argv, absent: NONE, parse: nothing }
}

function mergeBaseRevs(verb: string, revs: readonly string[], min: number): string[] {
  if (revs.length < min) {
    throw new TypeError(`typed-git: ${verb}: needs at least ${min} revs (got ${revs.length})`)
  }
  return revs.map((rev) => positional(verb, 'revs', rev))
}

/**
 * The revs no other rev given can reach (`git merge-base --independent
 * <revs>`): the tips that are not ancestors of another. Full shas, in git's
 * order. No `--` follows: `merge-base` takes no paths, and with one it lists
 * nothing.
 */
export function mergeBaseIndependent(revs: readonly string[]): GitVerb<string[]> {
  return {
    argv: ['merge-base', '--independent', ...mergeBaseRevs('mergeBaseIndependent', revs, 1)],
    absent: NONE,
    parse: trimmedLines,
  }
}

/**
 * The best common ancestor of all `revs` at once, for an octopus merge
 * (`git merge-base --octopus <revs>`), or `null` when they share none
 * (exit 1).
 */
export function mergeBaseOctopus(revs: readonly string[]): GitVerb<string | null> {
  return {
    argv: ['merge-base', '--octopus', ...mergeBaseRevs('mergeBaseOctopus', revs, 2)],
    absent: [1],
    parse: (r) => (r.exitCode === 0 ? (trimmedLines(r)[0] ?? null) : null),
  }
}

/** Options for {@link rmCached}. */
export interface RmCachedOptions {
  /** `-r`: a folder's files too. git refuses a folder without it. */
  recursive?: boolean | undefined
  /** `--ignore-unmatch`: a path that matches nothing is not an error. */
  ignoreUnmatch?: boolean | undefined
  /** `-q`: no line per removed path. */
  quiet?: boolean | undefined
}

/**
 * Stop tracking `paths` and keep the files
 * (`git rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>`). A path that
 * matches nothing throws, unless `ignoreUnmatch`. An empty `paths` throws a
 * `TypeError`.
 */
export function rmCached(paths: readonly string[], opts: RmCachedOptions = {}): GitVerb<void> {
  if (paths.length === 0) throw new TypeError('typed-git: rmCached: paths must not be empty')
  const argv = ['rm', '--cached']
  if (opts.recursive) argv.push('-r')
  if (opts.ignoreUnmatch) argv.push('--ignore-unmatch')
  if (opts.quiet) argv.push('-q')
  argv.push('--', ...paths)
  return { argv, absent: NONE, parse: nothing }
}

/** A remote with its URLs, from {@link remotesWithUrls}. */
export interface RemoteUrls {
  name: string
  /**
   * The URL `fetch` uses: the first `remote.<name>.url`, the only one
   * `remote -v` prints as fetch even when it is set more than once. Empty for
   * a remote with no `url`.
   */
  fetchUrls: string[]
  /**
   * The URLs `push` uses: the `pushurl` values, or every `url` value when
   * there are none. Empty for a remote with neither `url` nor `pushurl`.
   */
  pushUrls: string[]
}

/** `<name>\t<url> (fetch|push)`, with an optional ` [<filter>]`, or `<name>\t` for a remote with no `url`. */
const REMOTE_V_LINE = /^([^\t]+)\t(?:(.*) \((fetch|push)\)(?: \[[^\]]*\])?)?$/

/**
 * Every remote with its fetch and push URLs (`git remote -v`), in git's
 * order. A remote with no `url` is listed with an empty `fetchUrls`. The URLs
 * are as git will use them: an `insteadOf` or `pushInsteadOf` rewrite in the
 * config is already applied, as {@link remoteGetUrls} applies it.
 */
export function remotesWithUrls(): GitVerb<RemoteUrls[]> {
  return {
    argv: ['remote', '-v'],
    absent: NONE,
    parse(r) {
      const byName = new Map<string, RemoteUrls>()
      for (const line of splitLines(r.stdout)) {
        const m = REMOTE_V_LINE.exec(line.replace(/\r$/, ''))
        if (m === null) continue
        const [, name, url, kind] = m as unknown as [
          string,
          string,
          string | undefined,
          'fetch' | 'push' | undefined,
        ]
        let entry = byName.get(name)
        if (entry === undefined) {
          entry = { name, fetchUrls: [], pushUrls: [] }
          byName.set(name, entry)
        }
        // `<name>\t` alone: the remote has no `url`.
        if (url === undefined || kind === undefined) continue
        ;(kind === 'fetch' ? entry.fetchUrls : entry.pushUrls).push(url)
      }
      return [...byName.values()]
    },
  }
}
