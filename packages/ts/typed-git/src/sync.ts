/**
 * `Git` — the synchronous client, bound to one working directory and one
 * {@link CommandRunner}.
 *
 * It is synchronous on purpose. Git calls run one after another gain nothing
 * from being awaited, and a sync client does not force its callers to be
 * async. Use `AsyncGit` when the caller must not block, when calls run
 * concurrently, or when the work should run against a non-CLI backend.
 *
 * The contract is stated once in `./index.ts`: a declared absence returns a
 * value, everything else throws, `try` reports instead of throwing, and `raw`
 * skips the checks. Each verb's absence codes and parsing live in
 * `./verbs.ts`.
 *
 * Not here: any protocol with its own conflict rules, such as a lease
 * service's compare-and-swap ref operations. That is not general git.
 */

import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import {
  spawnRunner,
  spawnRunnerBytes,
  type BytesCommandRunner,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'

import {
  inOrder,
  planCatFileBatch,
  type CatFileBatchOptions,
  type CatFileEntry,
} from './cat-file.ts'
import { UnsupportedRequest } from './failure.ts'
import { versionedVerb } from './features.ts'
import { pinnedGitVersion, probeGitVersion, type GitVersion } from './git-version.ts'
import { softSync, triedSync, type Soft, type TriedSync } from './outcome.ts'
import { parseRemoteUrl, type RemoteCoordinate } from './remote-url.ts'
import { withoutRepositoryEnv } from './repository-vars.ts'
import { SOFT_TABLE } from './soft.ts'
import * as v from './verbs.ts'
import {
  bytesRunnerFor,
  configPrefix,
  gate,
  gateBytes,
  mergeEnv,
  parseRefRows,
  repoPrefix,
  repoStateFrom,
  literalPathspecs,
  stateFailure,
  positional,
  refused,
  worktreeId,
  REPO_STATE_MARKERS,
  splitLines,
  splitTrailingOptions,
  type AddOptions,
  type HasStagedChangesOptions,
  type ConfigEntry,
  type ObjectFormat,
  type ReflogEntry,
  type RemoteUrls,
  type PrunedWorktree,
  type WorktreePruneOptions,
  type RmCachedOptions,
  type SubmoduleSyncOptions,
  type MaintenanceRunOptions,
  type PullOptions,
  type CheckoutIndexOptions,
  type ReflogOptions,
  type RevSelection,
  type WorktreeLockOptions,
  type HashObjectFileOptions,
  type CachedCheckout,
  type Upstream,
  type LogOnelineOptions,
  type ShortShaOptions,
  type RestoreOptions,
  type RevertOptions,
  type RepoState,
  type StatusReport,
  type StatusReportOptions,
  type AheadBehind,
  type CherryEntry,
  type CommitTreeOptions,
  type CommitOptions,
  type HashObjectOptions,
  type MktreeEntry,
  type UpdateRefOptions,
  type CheckoutOptions,
  type ConfigGetOptions,
  type CloneOptions,
  type ConflictSide,
  type MergeOptions,
  type MergeOutcome,
  type MergeTreeOptions,
  type MergeTreeOutcome,
  type RebaseOptions,
  type RebaseOutcome,
  type RemoteGetUrlOptions,
  type IndexSubmodule,
  type TaggedFile,
  type UnmergedEntry,
  type ConfigSetOptions,
  type DiffEntry,
  type DiffNameOnlyOptions,
  type DiffStatOptions,
  type DiffNameStatusOptions,
  type DiffAddedFileOptions,
  type DiffNoIndexOptions,
  type DiffTextOptions,
  type DiffTreeOptions,
  type FetchManyOptions,
  type FetchOptions,
  type ForEachRefOptions,
  type GitConfigEntry,
  type GitEnv,
  type GitVerb,
  type GrepOptions,
  type InitOptions,
  type LogOptions,
  type IgnoreMatch,
  type AttrValue,
  type LsFilesOptions,
  type LsRemoteOptions,
  type LsTreeOptions,
  type NumstatEntry,
  type PushReport,
  type RemoteRef,
  type CleanOptions,
  type DiffCheckOptions,
  type DiffCheckResult,
  type StatusEntriesOptions,
  type StatusEntry,
  type StatusPorcelainOptions,
  type TreeEntry,
  type Worktree,
  type WorktreeAddOptions,
  type WorktreeMoveOptions,
  type GcOptions,
  type PushOptions,
  type RemoteSetBranchesOptions,
  type RemoteSetHeadOptions,
} from './verbs.ts'

/**
 * Per-call concerns that are not part of the operation itself.
 *
 * The synchronous counterpart of `GitCallOptions`, without `signal`. A
 * `spawnSync` child cannot be cancelled while it runs, so an `AbortSignal`
 * here would do nothing. Use `timeoutMs` instead.
 */
export interface GitSyncCallOptions {
  /**
   * Time limit for the call, enforced by the runner. Without it the client's
   * `timeoutMs` applies, and without that there is no cap.
   * An invalid value throws, as in command-seam (`RangeError` for 0, negative
   * or NaN; `TypeError` for a non-number).
   */
  timeoutMs?: number | undefined
  /**
   * Entries merged over the parent environment for this call only, over the
   * client's. An `undefined` value removes that variable from git's
   * environment, as in command-seam's `EnvOverrides`.
   */
  env?: GitEnv | undefined
  /**
   * `-c <key>=<value>` settings for this call only, after the client's, so a
   * call's entry wins for the same key. See `configPrefix` in `verbs.ts`.
   */
  config?: readonly GitConfigEntry[] | undefined
  /**
   * Cap on each output stream, in bytes; 256 MB when omitted. Past it the
   * runner kills the child and the call throws the classified failure. command-seam's
   * Bun test capture path (the Bun runtime with `NODE_ENV=test`) does not
   * apply it.
   */
  maxOutputBytes?: number | undefined
}

/** A typed git client bound to one working directory. */
export class Git {
  readonly cwd: string
  private readonly runner: CommandRunner
  private readonly bytesRunner: BytesCommandRunner | undefined
  private readonly boundGitDir: string | undefined
  private readonly workTree: string | undefined
  private readonly env: GitEnv | undefined
  private readonly config: readonly GitConfigEntry[] | undefined
  private readonly timeoutMs: number | undefined
  private readonly gitVersionOption: string | undefined
  private readonly pinnedVersion: GitVersion | undefined
  private tried: TriedSync<Git> | undefined
  private softened: Soft<Git> | undefined

  /**
   * `gitDir` / `workTree` name the repository this client works on. They are
   * added to every call as `--git-dir` / `--work-tree`. Use them for a repo
   * that is not the process's own tree, such as a bare store or a checkout
   * whose `.git` lives elsewhere.
   *
   * They belong to the client, not to one call, because the repository is
   * fixed for the client the same way `cwd` is. `AsyncGit` takes them on its
   * backend instead (`cliBackend({ gitDir })`). A non-CLI backend has no
   * `--git-dir` to receive, so the option goes on whatever spawns git. For
   * the sync client, that is the client itself.
   *
   * `env` works the same way for the environment: its entries go to every
   * call, under the call's own `env`, and an `undefined` value removes the
   * variable (`{ GIT_DIR: undefined }` keeps a hook's `GIT_DIR` from leaking
   * in). `config` is a list of `-c <key>=<value>` settings added to every
   * call, before the call's own `config`. See `cliBackend` in `backend.ts`.
   *
   * `timeoutMs` is the default time limit for every call; a call's own
   * `timeoutMs` replaces it. The sync runner kills only the direct child on a
   * timeout. To kill the whole process group, use `AsyncGit` with
   * `cliBackend({ processGroup: true })`.
   *
   * This client takes a `runner`, where `AsyncGit` takes a `backend`. The
   * default runner spawns the `git` found on an absolute `PATH` entry, so a
   * `git` file in the checkout cannot run in its place. Tests pass a fake
   * `CommandRunner`.
   *
   * Neither client has a default timeout unless `timeoutMs` sets one. This client kills a child whose
   * output on one stream passes 256 MB; `AsyncGit` has no output cap. The
   * `maxOutputBytes` call option sets the cap per call on both.
   *
   * `gitVersion` pins the git version: `'2.55.0'`, or a whole
   * `git version …` line. Version-gated verbs then use it and never run
   * `git --version`, and {@link Git.version} returns it. Set it with a fake
   * runner, so the fake answers only the verbs under test. An unparsable
   * value throws a `RangeError` here.
   *
   * `bytesRunner` runs {@link Git.rawBytes} and {@link Git.rawBytesChecked},
   * which keep stdout as bytes. Without `runner` it defaults to
   * `spawnRunnerBytes` with the same `PATH` rule. A client given a `runner`
   * and no `bytesRunner` throws `UnsupportedRequest` from those two, so a
   * fake or a supervised runner is never bypassed by a default spawn. It is
   * experimental, as command-seam's bytes runners are.
   */
  constructor(
    cwd: string,
    opts: {
      runner?: CommandRunner | undefined
      bytesRunner?: BytesCommandRunner | undefined
      gitDir?: string | undefined
      workTree?: string | undefined
      env?: GitEnv | undefined
      config?: readonly GitConfigEntry[] | undefined
      timeoutMs?: number | undefined
      gitVersion?: string | undefined
    } = {},
  ) {
    this.cwd = cwd
    this.gitVersionOption = opts.gitVersion
    this.pinnedVersion = pinnedGitVersion(opts.gitVersion)
    this.runner = opts.runner ?? spawnRunner('git', { absolutePathOnly: true })
    this.bytesRunner = bytesRunnerFor(opts, () =>
      spawnRunnerBytes('git', { absolutePathOnly: true }),
    )
    this.boundGitDir = opts.gitDir
    this.workTree = opts.workTree
    this.env = opts.env
    // Checked here, so a bad key fails where the client is built.
    configPrefix(opts.config)
    this.config = opts.config
    this.timeoutMs = opts.timeoutMs
  }

  /**
   * The same client in a different directory, with the same runners,
   * repository options, client-level `env`, `config`, `timeoutMs` and
   * `gitVersion`.
   */
  at(cwd: string): Git {
    return new Git(cwd, {
      ...this.sharedOptions(),
      gitDir: this.boundGitDir,
      workTree: this.workTree,
      env: this.env,
    })
  }

  /**
   * The same client in another directory without the repository binding:
   * no `gitDir` or `workTree`, and every one of `REPOSITORY_VARS` unset in
   * `env`, so a `GIT_DIR` from the client's `env` or the parent's does not
   * pick the repository either. Runners, the rest of `env`, `config`,
   * `timeoutMs` and `gitVersion` are kept. The composed helpers that act on another folder
   * ({@link Git.worktreeIsHealthy}, {@link Git.cloneAtRef},
   * {@link Git.cachedCheckout}) run through it, so a bound client does not
   * act on its bound repository there.
   */
  private unboundAt(cwd: string): Git {
    return new Git(cwd, { ...this.sharedOptions(), env: withoutRepositoryEnv(this.env) })
  }

  /** The options `at` and `unboundAt` both carry over. */
  private sharedOptions() {
    return {
      runner: this.runner,
      bytesRunner: this.bytesRunner,
      config: this.config,
      timeoutMs: this.timeoutMs,
      gitVersion: this.gitVersionOption,
    }
  }

  /**
   * Every method again, returning the failure instead of throwing.
   * `git.try.topLevel()` is a `Result<string | null, GitFailure>`: `{ ok: true, value }`
   * or `{ ok: false, error }` with a classified {@link GitFailure}.
   * A declared absence is `ok: true`. See `./outcome.ts`.
   *
   * The type leaves out the `raw*` methods
   * and `at`, but at runtime the proxy wraps them too: `git.try.raw(argv)`
   * returns `{ ok: true, value }`. Call those on the client itself.
   */
  get try(): TriedSync<Git> {
    return (this.tried ??= triedSync(this))
  }

  /**
   * Each verb with an absence value (`null`, `[]` or `false`) returns that
   * value when git fails, instead of throwing. It is for callers that treat
   * "could not ask" the same as "nothing there": `git.soft.resolveRef(x)` is
   * `null` both for a missing ref and for a broken repo. Use `try` when the
   * failure itself matters.
   *
   * As with `try`, the proxy also wraps the `raw*` methods and `at` at
   * runtime, though the type leaves them out.
   */
  get soft(): Soft<Git> {
    // Explicit type argument: otherwise TS 5.x infers the polymorphic `this`.
    return (this.softened ??= softSync<Git>(this, SOFT_TABLE))
  }

  // ── escape hatch ──────────────────────────────────────────────────────────

  /** Runs any git argv without checking the exit code. For git commands that have no verb here. */
  raw(
    argv: string[],
    opts: GitSyncCallOptions & { input?: string | undefined } = {},
  ): CommandResult {
    return this.runner.run(this.argv(argv, opts), this.runOpts(opts))
  }

  /**
   * Runs any git argv and throws the classified failure on a non-zero exit, or
   * on output cut short at the output cap or a timeout, as every verb does.
   *
   * Several git commands write the reason for a failure to stdout, not stderr:
   * a rejecting hook, `commit` on a clean tree, `apply --check`. Report
   * `e.failure.detail`, which holds both streams.
   */
  rawChecked(
    argv: string[],
    opts: GitSyncCallOptions & { input?: string | undefined } = {},
  ): CommandResult {
    // Through `gate`, like `AsyncGit.rawChecked`. The seam's `runChecked`
    // checks only the exit code, so it would accept cut-short output.
    const verb: GitVerb<CommandResult> = { argv, absent: [], parse: (r) => r }
    if (opts.input !== undefined) verb.input = opts.input
    return this.exec(verb, opts)
  }

  /**
   * {@link Git.raw} with stdout as the bytes git wrote, never decoded: for
   * output that is hashed or replayed, such as a blob, `status -z` with
   * names that are not UTF-8, or `diff --binary` of a file that is not
   * UTF-8. Stderr is still text. Runs on the `bytesRunner`; throws
   * `UnsupportedRequest` when the client has none (see the constructor).
   *
   * @experimental command-seam's bytes runners are experimental.
   */
  rawBytes(
    argv: string[],
    opts: GitSyncCallOptions & { input?: string | undefined } = {},
  ): CommandResult<Buffer> {
    return this.bytes().run(this.argv(argv, opts), this.runOpts(opts))
  }

  /**
   * {@link Git.rawBytes} that throws the classified failure on a non-zero
   * exit, or on output cut short at the output cap or a timeout, as
   * {@link Git.rawChecked} does. The failure's `cause.result.stdout` is the
   * stdout decoded as UTF-8.
   *
   * @experimental command-seam's bytes runners are experimental.
   */
  rawBytesChecked(
    argv: string[],
    opts: GitSyncCallOptions & { input?: string | undefined } = {},
  ): CommandResult<Buffer> {
    const ran = this.argv(argv, opts)
    return gateBytes(this.bytes().run(ran, this.runOpts(opts)), ran)
  }

  /**
   * Many objects at once, byte-exact: `names` are anything `git cat-file`
   * reads, such as `rev:path` or a sha. Runs `cat-file --batch-check` for the
   * sizes, then `cat-file --batch` for the blobs within `maxBytes`, a few
   * processes in all, on the `bytesRunner`. The map is keyed by the names
   * given. Throws the classified failure if git fails, `UnsupportedRequest`
   * when the client has no bytes runner, and `TypeError` for a name that is
   * empty or holds a newline, a NUL or a trailing CR. See {@link CatFileEntry}.
   *
   * @experimental command-seam's bytes runners are experimental.
   */
  catFileBatch(
    names: readonly string[],
    opts: GitSyncCallOptions & CatFileBatchOptions = {},
  ): Map<string, CatFileEntry> {
    const all = new Map<string, CatFileEntry>()
    for (const chunk of this.catFileBatchChunks(names, opts)) {
      for (const [name, entry] of chunk) all.set(name, entry)
    }
    return inOrder(names, all)
  }

  /**
   * {@link Git.catFileBatch} one group of blobs at a time (about `chunkBytes`
   * each), so a caller can use the bytes and drop them before the next read.
   * The first map also holds every entry that needed no content read.
   *
   * @experimental command-seam's bytes runners are experimental.
   */
  *catFileBatchChunks(
    names: readonly string[],
    opts: GitSyncCallOptions & CatFileBatchOptions = {},
  ): Generator<Map<string, CatFileEntry>, void, undefined> {
    const { maxBytes, chunkBytes, ...call } = opts
    const plan = planCatFileBatch(names, { maxBytes, chunkBytes })
    let step = plan.next()
    while (step.done !== true) {
      if (step.value.type === 'chunk') {
        yield step.value.entries
        step = plan.next()
      } else {
        const { argv, input, maxOutputBytes } = step.value
        const run = { ...call, input, maxOutputBytes: call.maxOutputBytes ?? maxOutputBytes }
        step = plan.next(this.rawBytesChecked(argv, run).stdout)
      }
    }
  }

  private bytes(): BytesCommandRunner {
    if (this.bytesRunner === undefined) {
      throw new UnsupportedRequest('rawBytes', 'Git with a runner and no bytesRunner')
    }
    return this.bytesRunner
  }

  /**
   * The verb's argv, after this client's `--git-dir` / `--work-tree` flags and
   * the client's, then the call's, `-c` settings.
   */
  private argv(argv: string[], opts: GitSyncCallOptions = {}): string[] {
    const prefix = this.prefix(opts)
    return prefix.length === 0 ? argv : [...prefix, ...argv]
  }

  private prefix(opts: GitSyncCallOptions): string[] {
    return [
      ...repoPrefix(this.boundGitDir, this.workTree),
      ...configPrefix(this.config),
      ...configPrefix(opts.config),
    ]
  }

  private runOpts(opts: GitSyncCallOptions & { input?: string | undefined }): CommandRunOptions {
    const run: CommandRunOptions = { cwd: this.cwd }
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs
    if (timeoutMs !== undefined) run.timeoutMs = timeoutMs
    if (opts.maxOutputBytes !== undefined) run.maxOutputBytes = opts.maxOutputBytes
    // Per-call entries win over the client's.
    const env = mergeEnv(this.env, opts.env)
    if (env !== undefined) run.env = env
    if (opts.input !== undefined) run.input = opts.input
    return run
  }

  /**
   * Run one verb from the table and check its result with `gate`. A verb that
   * `needs` a git feature first gets the form this runner's git can run (see
   * `versionedVerb` in `features.ts`), which probes the version once.
   */
  private exec<T>(gated: GitVerb<T>, opts: GitSyncCallOptions = {}): T {
    const run = this.runOpts(opts)
    let verb = gated
    if (gated.needs !== undefined) {
      const prefix = this.prefix(opts)
      // A failed probe names this verb's argv, not `--version`.
      const have =
        this.pinnedVersion ??
        probeGitVersion(this.runner, {
          env: run.env,
          timeoutMs: run.timeoutMs,
          report: [...prefix, ...gated.argv],
        })
      verb = versionedVerb(gated, have, prefix)
    }
    if (verb.input !== undefined) run.input = verb.input
    // The verb's own entries (the C locale) win over the client's and the call's.
    if (verb.env !== undefined) run.env = { ...run.env, ...verb.env }
    // The prefixed argv is what ran, so it is what a `CommandFailed` reports.
    const argv = this.argv(verb.argv, opts)
    return gate(verb, this.runner.run(argv, run), argv)
  }

  // ── queries ───────────────────────────────────────────────────────────────

  /**
   * The git this client's runner runs, from `git --version`. Probed on the
   * first call (or the first version-gated verb) and cached for the runner,
   * so a client that never asks never spawns it. Throws the classified
   * failure when git cannot run (`not-installed`), and an `exit` failure when
   * the output is not a version line. With the `gitVersion` option it is that
   * version, and nothing runs.
   */
  version(opts: GitSyncCallOptions = {}): GitVersion {
    if (this.pinnedVersion !== undefined) return this.pinnedVersion
    const run = this.runOpts(opts)
    return probeGitVersion(this.runner, {
      env: run.env,
      timeoutMs: run.timeoutMs,
      report: ['--version'],
    })
  }

  /** A file's content at a rev (`git show <rev>:<relPath>`), null if absent. */
  showAtRev(rev: string, relPath: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.showAtRev(rev, relPath), opts)
  }

  /**
   * A file's content at a rev, throwing when the path is missing. Use it when
   * a missing file is an error. See `showAtRevChecked` in `verbs.ts`.
   */
  showAtRevChecked(rev: string, relPath: string, opts: GitSyncCallOptions = {}): string {
    return this.exec(v.showAtRevChecked(rev, relPath), opts)
  }

  /**
   * Trimmed `git rev-parse <args>` output, for a query no other verb covers. See `revParse` in `verbs.ts`; for a ref, prefer
   * {@link Git.resolveRef}.
   *
   * Variadic. Call options go last, as an object:
   * `revParse('--show-toplevel', { timeoutMs: 5000 })`. The args are flags by
   * design, so a value that starts with `-` is not refused here.
   */
  revParse(...args: string[] | [...string[], GitSyncCallOptions]): string | null {
    const [argv, opts] = splitTrailingOptions<GitSyncCallOptions>(args)
    return this.exec(v.revParse(...argv), opts)
  }

  /**
   * The sha `ref` resolves to, or null when it does not
   * (`rev-parse --verify --quiet`). An unreadable store throws.
   */
  resolveRef(ref: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.resolveRef(ref), opts)
  }

  /**
   * The unique abbreviated name of `rev` (`rev-parse --verify --quiet --short[=<n>]`); `null` when it does not resolve.
   */
  shortSha(rev: string, opts: GitSyncCallOptions & ShortShaOptions = {}): string | null {
    return this.exec(v.shortSha(rev, opts), opts)
  }

  /**
   * True iff this repository has any history: `resolveRef("HEAD") !== null`.
   *
   * Use it to check that a repository is readable. False means only an unborn
   * HEAD. An unreadable store throws rather than reading as empty, which is
   * why this is not `objectExists("HEAD")`.
   */
  hasHistory(opts: GitSyncCallOptions = {}): boolean {
    return this.resolveRef('HEAD', opts) !== null
  }

  /**
   * HEAD's shortname (`rev-parse --abbrev-ref HEAD`). Reports the literal
   * `"HEAD"` on a detached HEAD, where {@link Git.currentBranch} reports null.
   * Throws on an unborn HEAD.
   */
  headRef(opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.headRef(), opts)
  }

  /** Absolute repo top-level directory, or null outside a repo. */
  topLevel(opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.topLevel(), opts)
  }

  /**
   * The shared `.git` dir (worktree-aware) as an absolute path, or null outside
   * a repo — see `gitCommonDir` in `verbs.ts`.
   */
  gitCommonDir(opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.gitCommonDir(), opts)
  }

  /**
   * This worktree's own `.git` dir as an absolute path, or null outside a repo
   * — see `gitDir` in `verbs.ts`. Not the constructor's `gitDir` option, which
   * binds the client to a repository.
   */
  gitDir(opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.gitDir(), opts)
  }

  /**
   * Where `name` lives in the git directory, as an absolute path
   * (`rev-parse --path-format=absolute --git-path`). Worktree-aware: see
   * {@link gitPath} in `verbs.ts`.
   */
  gitPath(name: string, opts: GitSyncCallOptions = {}): string {
    return this.exec(v.gitPath(name), opts)
  }

  /** {@link Git.gitPath} for several names in one `rev-parse`, in the order given. */
  gitPaths(names: readonly string[], opts: GitSyncCallOptions = {}): string[] {
    return this.exec(v.gitPaths(names), opts)
  }

  /** The repository's object format, `sha1` or `sha256` (`rev-parse --show-object-format`). */
  objectFormat(opts: GitSyncCallOptions = {}): ObjectFormat {
    return this.exec(v.objectFormat(), opts)
  }

  /**
   * What a symbolic ref points at (full refname), or null when it is not one —
   * see `symbolicRef` in `verbs.ts`.
   */
  symbolicRef(ref: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.symbolicRef(ref), opts)
  }

  /**
   * The primary checkout that owns this working directory, or null when it is
   * not inside a repository, and for some bare stores (see below).
   *
   * It is correct when the cwd is a linked worktree too: `gitCommonDir()` is
   * worktree-aware and absolute. When that store is named `.git`, its parent
   * is the answer, without checking that the store is not bare: a bare
   * `proj/.git` with worktrees answers `proj`, which is no working tree.
   * Otherwise (a submodule's `.git/modules/<name>`, a `--separate-git-dir`
   * clone, a bare store such as `proj/.bare`) it is `core.worktree`, this
   * checkout when the cwd is the main worktree, or the first `worktree list`
   * entry. When that entry is bare, as it is for such a store, the answer is
   * null.
   */
  mainCheckout(opts: GitSyncCallOptions = {}): string | null {
    const common = this.gitCommonDir(opts)
    if (common === null) return null
    if (basename(common) === '.git') return dirname(common)
    const configured = this.configGet('core.worktree', opts)
    if (configured !== null) return resolve(common, configured)
    if (this.gitDir(opts) === common) return this.topLevel(opts)
    const main = this.worktrees(opts)[0]
    return main === undefined || main.bare ? null : main.path
  }

  /**
   * Current branch shortname, or null when detached. In a repo with no
   * commits, the branch the first commit will be on. Throws outside a repo.
   */
  currentBranch(opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.currentBranch(), opts)
  }

  /**
   * `git status --porcelain` lines; `[]` on a clean tree, and a throw outside
   * a repository. `paths` narrows the report to those pathspecs.
   */
  statusPorcelain(opts: GitSyncCallOptions & StatusPorcelainOptions = {}): string[] {
    return this.exec(v.statusPorcelain(opts), opts)
  }

  /** Every changed or untracked file, and ignored ones with `ignored`. See {@link statusEntries} in `verbs.ts`. */
  statusEntries(opts: GitSyncCallOptions & StatusEntriesOptions = {}): StatusEntry[] {
    return this.exec(v.statusEntries(opts), opts)
  }

  /**
   * Branch, upstream, ahead/behind and each path's staged, unstaged, untracked
   * and unmerged state, in one `git status --porcelain=v2`. A merge or rebase
   * under way is {@link Git.repoState}. See {@link statusReport} in `verbs.ts`.
   */
  statusReport(opts: GitSyncCallOptions & StatusReportOptions = {}): StatusReport {
    return this.exec(v.statusReport(opts), opts)
  }

  /**
   * Whether a merge, rebase, `git am`, cherry-pick, revert or bisect is under
   * way, and whether HEAD is detached. Two git calls: one `rev-parse
   * --git-path` for the marker files, read in this worktree's own git dir
   * (a linked worktree does not see the main checkout's merge), then
   * `symbolic-ref HEAD`. The markers are checked on the local file system.
   */
  repoState(opts: GitSyncCallOptions = {}): RepoState {
    const paths = this.gitPaths(REPO_STATE_MARKERS, opts)
    return repoStateFrom(
      paths.map((p) => existsSync(p)),
      this.symbolicRef('HEAD', opts) !== null,
    )
  }

  /**
   * True iff anything is staged (`diff --no-relative --cached --quiet` exits 1). On an
   * unborn HEAD the index is compared against the empty tree. See
   * `hasStagedChanges` in `verbs.ts`.
   */
  hasStagedChanges(opts: GitSyncCallOptions & HasStagedChangesOptions = {}): boolean {
    return this.exec(v.hasStagedChanges(opts), opts)
  }

  /** True iff the working tree has any staged/unstaged/untracked change. */
  isDirty(opts: GitSyncCallOptions & StatusPorcelainOptions = {}): boolean {
    return this.statusPorcelain(opts).length > 0
  }

  /** Local branch shortnames matching `pattern` (all when omitted); a detached HEAD is not one. */
  branches(pattern?: string | undefined, opts: GitSyncCallOptions = {}): string[] {
    return this.exec(v.branches(pattern), opts)
  }

  /** True iff local branch `name` exists (exact match). */
  branchExists(name: string, opts: GitSyncCallOptions = {}): boolean {
    return this.branches(name, opts).includes(name)
  }

  /** `git worktree list --porcelain`, parsed. Throws outside a repo. */
  worktrees(opts: GitSyncCallOptions = {}): Worktree[] {
    return this.exec(v.worktrees(), opts)
  }

  /** Merge base of two revs, or null when the histories are unrelated. */
  mergeBase(a: string, b: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.mergeBase(a, b), opts)
  }

  /** The revs no other given rev reaches (`merge-base --independent`). */
  mergeBaseIndependent(revs: readonly string[], opts: GitSyncCallOptions = {}): string[] {
    return this.exec(v.mergeBaseIndependent(revs), opts)
  }

  /** The common ancestor of all `revs` (`merge-base --octopus`); `null` when they share none. */
  mergeBaseOctopus(revs: readonly string[], opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.mergeBaseOctopus(revs), opts)
  }

  /** Subject line of a ref's HEAD commit (`log --no-show-signature -1 --format=%s`), or null. */
  logSubject(ref: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.logSubject(ref), opts)
  }

  /** `git config --get <key>`, or null when unset. `scope` reads one file only. */
  configGet(key: string, opts: GitSyncCallOptions & ConfigGetOptions = {}): string | null {
    return this.exec(v.configGet(key, opts), opts)
  }

  /** Every value of a multi-valued key, verbatim; `[]` when unset. */
  configGetAll(key: string, opts: GitSyncCallOptions & ConfigGetOptions = {}): string[] {
    return this.exec(v.configGetAll(key, opts), opts)
  }

  /**
   * Every key matching `pattern`, with each value (`config --get-regexp -z`); `[]` when none match.
   */
  configGetRegexp(
    pattern: string,
    opts: GitSyncCallOptions & ConfigGetOptions = {},
  ): ConfigEntry[] {
    return this.exec(v.configGetRegexp(pattern, opts), opts)
  }

  /**
   * A key read as a boolean by git, or null when unset. A value git cannot
   * read as a boolean throws.
   */
  configGetBool(key: string, opts: GitSyncCallOptions & ConfigGetOptions = {}): boolean | null {
    return this.exec(v.configGetBool(key, opts), opts)
  }

  /** True iff `rev` resolves to an object (`cat-file -e`). */
  objectExists(rev: string, opts: GitSyncCallOptions = {}): boolean {
    return this.exec(v.objectExists(rev), opts)
  }

  /**
   * `ls-remote` rows for a remote (optionally pattern-filtered). `[]` means
   * the remote has no matching refs; an unreachable remote throws.
   * `timeoutMs` limits the network call.
   */
  lsRemote(
    remote: string,
    pattern?: string | undefined,
    opts: GitSyncCallOptions & LsRemoteOptions = {},
  ): RemoteRef[] {
    return this.exec(v.lsRemote(remote, pattern, opts), opts)
  }

  /**
   * The subset of `relPaths` that .gitignore rules ignore. Throws outside a
   * repository. Fail-closed callers: see `checkIgnore` in `verbs.ts`.
   */
  checkIgnore(relPaths: string[], opts: GitSyncCallOptions = {}): Set<string> {
    if (relPaths.length === 0) return new Set()
    return this.exec(v.checkIgnore(relPaths), opts)
  }

  /**
   * The ignore rule (file, line, pattern) behind each of `relPaths` that a rule mentions;
   * see `checkIgnoreVerbose` in `verbs.ts`. Throws outside a repository.
   */
  checkIgnoreVerbose(relPaths: string[], opts: GitSyncCallOptions = {}): IgnoreMatch[] {
    if (relPaths.length === 0) return []
    return this.exec(v.checkIgnoreVerbose(relPaths), opts)
  }

  /**
   * Each of `attrs` for each of `relPaths`, `.gitattributes` as git reads it; see `checkAttr` in
   * `verbs.ts`. An empty list of either returns `[]` without calling git.
   */
  checkAttr(attrs: string[], relPaths: string[], opts: GitSyncCallOptions = {}): AttrValue[] {
    if (attrs.length === 0 || relPaths.length === 0) return []
    return this.exec(v.checkAttr(attrs, relPaths), opts)
  }

  /**
   * Tracked and/or untracked file paths (`ls-files -z`). Throws outside a
   * repository, where `topLevel()` returns null — see `lsFiles` in `verbs.ts`.
   */
  lsFiles(opts: GitSyncCallOptions & LsFilesOptions = {}): string[] {
    return this.exec(v.lsFiles(opts), opts)
  }

  /** Tracked files with their `ls-files -v` tag — see `lsFilesTagged` in `verbs.ts`. */
  lsFilesTagged(opts: GitSyncCallOptions = {}): TaggedFile[] {
    return this.exec(v.lsFilesTagged(), opts)
  }

  /** The submodules the index records, as `{ path, commit }` — see `submodules` in `verbs.ts`. */
  submodules(opts: GitSyncCallOptions = {}): IndexSubmodule[] {
    return this.exec(v.submodules(), opts)
  }

  /**
   * The unified diff; `""` when nothing differs. A bad rev, or a cwd outside a
   * repository, throws. See `diffText` in `verbs.ts`.
   */
  diffText(rev?: string | undefined, opts: GitSyncCallOptions & DiffTextOptions = {}): string {
    return this.exec(v.diffText(rev, opts), opts)
  }

  /**
   * One untracked file rendered as an all-added diff. A path git cannot read
   * throws. See `diffAddedFile` in `verbs.ts`.
   */
  diffAddedFile(relPath: string, opts: GitSyncCallOptions & DiffAddedFileOptions = {}): string {
    return this.exec(v.diffAddedFile(relPath, opts), opts)
  }

  /**
   * The diff between two paths on disk, files or directories, with no
   * repository needed: `''` when they are the same, the diff text when they
   * differ (git's exit 1). A path git cannot read throws. See `diffNoIndex`
   * in `verbs.ts`.
   */
  diffNoIndex(a: string, b: string, opts: GitSyncCallOptions & DiffNoIndexOptions = {}): string {
    return this.exec(v.diffNoIndex(a, b, opts), opts)
  }

  /** `for-each-ref` rows, one line each, in the caller's format. */
  forEachRef(
    pattern: string | string[],
    opts: GitSyncCallOptions & ForEachRefOptions = {},
  ): string[] {
    return this.exec(v.forEachRef(pattern, opts), opts)
  }

  /**
   * Local refs matching `pattern` as `{ sha, ref }` rows — `ls-remote`'s
   * shape, for the repository you are standing in.
   */
  refs(pattern: string | string[], opts: GitSyncCallOptions = {}): RemoteRef[] {
    return parseRefRows(this.forEachRef(pattern, opts))
  }

  /** Changed paths (`diff --name-only -z`); `[]` when nothing changed. */
  diffNameOnly(opts: GitSyncCallOptions & DiffNameOnlyOptions = {}): string[] {
    return this.exec(v.diffNameOnly(opts), opts)
  }

  /** The `diff --stat` summary as raw stdout; empty when nothing changed. */
  diffStat(opts: GitSyncCallOptions & DiffStatOptions = {}): string {
    return this.exec(v.diffStat(opts), opts)
  }

  /** `git diff --check`: whitespace errors and conflict markers; findings are not a throw. */
  diffCheck(opts: GitSyncCallOptions & DiffCheckOptions = {}): DiffCheckResult {
    return this.exec(v.diffCheck(opts), opts)
  }

  /** Changed paths with their status; renames report the destination. */
  diffNameStatus(opts: GitSyncCallOptions & DiffNameStatusOptions = {}): DiffEntry[] {
    return this.exec(v.diffNameStatus(opts), opts)
  }

  /**
   * `git log` as raw stdout — the caller's `--format`, unsplit and untrimmed.
   * Throws on an empty repository; probe {@link Git.hasHistory} first, or use
   * `git.try.log()`. See `log` in `verbs.ts`.
   */
  log(opts: GitSyncCallOptions & LogOptions = {}): string {
    return this.exec(v.log(opts), opts)
  }

  /**
   * `<short sha> <subject>` lines, newest first, without decorations. Takes `log`'s revision, path and limit options.
   */
  logOneline(opts: GitSyncCallOptions & LogOnelineOptions = {}): string[] {
    return this.exec(v.logOneline(opts), opts)
  }

  /**
   * {@link Git.log}, split into non-blank lines.
   *
   * For a one-record-per-line `--format` only. A format that frames its own
   * records with `%x1e`, or interleaves `--name-status` blocks, must read the
   * bytes from `log`.
   */
  logLines(opts: GitSyncCallOptions & LogOptions = {}): string[] {
    return splitLines(this.log(opts))
  }

  /**
   * The entries of a tree at a rev (`ls-tree -z`); `[]` for a pathspec that
   * matches nothing, and a throw for a rev that does not resolve.
   */
  lsTree(rev: string, opts: GitSyncCallOptions & LsTreeOptions = {}): TreeEntry[] {
    return this.exec(v.lsTree(rev, opts), opts)
  }

  /**
   * The paths and statuses one commit changed. Pass `root` for a commit that
   * may be the first one — without it a root commit reports nothing.
   */
  diffTree(rev: string, opts: GitSyncCallOptions & DiffTreeOptions = {}): DiffEntry[] {
    return this.exec(v.diffTree(rev, opts), opts)
  }

  /**
   * Per-file line counts for one commit (`diff-tree --numstat -z`); `null`
   * counts for a binary file. Same options as {@link Git.diffTree}, except
   * `findRenames`, which it ignores.
   */
  diffTreeNumstat(rev: string, opts: GitSyncCallOptions & DiffTreeOptions = {}): NumstatEntry[] {
    return this.exec(v.diffTreeNumstat(rev, opts), opts)
  }

  /**
   * The paths one commit changed, a rename's two paths both listed
   * (`diff-tree -r -z --no-commit-id --root --no-renames --name-only <rev> --`).
   */
  commitPaths(rev: string, opts: GitSyncCallOptions = {}): string[] {
    return this.exec(v.commitPaths(rev), opts)
  }

  /** Matching lines (`git grep`); `[]` for no matches, a throw for a failure. */
  grep(pattern: string, opts: GitSyncCallOptions & GrepOptions = {}): string[] {
    return this.exec(v.grep(pattern, opts), opts)
  }

  /**
   * True iff `a` is an ancestor of `b`. A rev that does not resolve throws
   * rather than reading as "no".
   */
  isAncestor(a: string, b: string, opts: GitSyncCallOptions = {}): boolean {
    return this.exec(v.isAncestor(a, b), opts)
  }

  /** How far `tip` has diverged from `base`. See {@link AheadBehind}. */
  aheadBehind(base: string, tip: string, opts: GitSyncCallOptions = {}): AheadBehind {
    return this.exec(v.aheadBehind(base, tip), opts)
  }

  /** How many commits the selection walks (`rev-list --count <revs> -- [paths]`). */
  revListCount(opts: GitSyncCallOptions & RevSelection = {}): number {
    return this.exec(v.revListCount(opts), opts)
  }

  /** The reflog of `ref` (HEAD when omitted), newest first (`log --no-show-signature -g -z`). */
  reflog(ref?: string | undefined, opts: GitSyncCallOptions & ReflogOptions = {}): ReflogEntry[] {
    return this.exec(v.reflog(ref, opts), opts)
  }

  /**
   * Commits on `head` (default `HEAD`) that `upstream` lacks, each marked by
   * whether `upstream` has the same patch. See {@link CherryEntry}.
   */
  cherry(upstream: string, head?: string, opts: GitSyncCallOptions = {}): CherryEntry[] {
    return this.exec(v.cherry(upstream, head), opts)
  }

  /** Write a commit for `tree` and return its sha; no ref moves. Needs a git identity. */
  commitTree(tree: string, commitOpts: CommitTreeOptions, opts: GitSyncCallOptions = {}): string {
    return this.exec(v.commitTree(tree, commitOpts), opts)
  }

  /**
   * The blob sha of `content`; `{ write: true }` also writes the blob. See
   * `hashObject` in `verbs.ts`.
   */
  hashObject(content: string, opts: GitSyncCallOptions & HashObjectOptions = {}): string {
    return this.exec(v.hashObject(content, opts), opts)
  }

  /**
   * The object id of the file at `path` (`hash-object [-t <type>] [-w] [--no-filters] -- <path>`).
   */
  hashObjectFile(path: string, opts: GitSyncCallOptions & HashObjectFileOptions = {}): string {
    return this.exec(v.hashObjectFile(path, opts), opts)
  }

  /** Write a tree of `entries` and return its sha; no ref moves. See `mktree` in `verbs.ts`. */
  mktree(entries: readonly MktreeEntry[], opts: GitSyncCallOptions = {}): string {
    return this.exec(v.mktree(entries), opts)
  }

  /** Load `rev`'s tree into the index; pass `env: { GIT_INDEX_FILE }` to use a temporary one. See `readTree` in `verbs.ts`. */
  readTree(rev: string, opts: GitSyncCallOptions = {}): void {
    this.exec(v.readTree(rev), opts)
  }

  /** Write the index as a tree and return its sha; no ref moves. See `writeTree` in `verbs.ts`. */
  writeTree(opts: GitSyncCallOptions = {}): string {
    return this.exec(v.writeTree(), opts)
  }

  /** Configured remote names (`git remote`); `[]` when there are none. */
  remotes(opts: GitSyncCallOptions = {}): string[] {
    return this.exec(v.remotes(), opts)
  }

  /** Every remote with its fetch and push URLs (`remote -v`), `insteadOf` rewrites applied. */
  remotesWithUrls(opts: GitSyncCallOptions = {}): RemoteUrls[] {
    return this.exec(v.remotesWithUrls(), opts)
  }

  /**
   * A remote's fetch URL (push URL with `push`), or null when no remote by
   * that name exists.
   */
  remoteGetUrl(name: string, opts: GitSyncCallOptions & RemoteGetUrlOptions = {}): string | null {
    return this.exec(v.remoteGetUrl(name, opts), opts)
  }

  /** Every URL a remote has (push URLs with `push`); `[]` for an unknown remote. */
  remoteGetUrls(name: string, opts: GitSyncCallOptions & RemoteGetUrlOptions = {}): string[] {
    return this.exec(v.remoteGetUrls(name, opts), opts)
  }

  /**
   * The full refname the remote's HEAD points at, asked over the network; null
   * when the remote names none. See `remoteHead` in `verbs.ts`.
   */
  remoteHead(remote: string, opts: GitSyncCallOptions = {}): string | null {
    return this.exec(v.remoteHead(remote), opts)
  }

  /**
   * The coordinate (`owner`, `repo`, `host`, `port`) a remote's URL names, or
   * null when no such remote exists or its URL names no project. Any host: see
   * {@link parseRemoteUrl}. Outside a repository it throws, like
   * {@link Git.remoteGetUrl}. It is a helper, not a verb: it parses after the
   * verb runs, so each client has its own copy.
   */
  remoteOwnerRepo(remote = 'origin', opts: GitSyncCallOptions = {}): RemoteCoordinate | null {
    const url = this.remoteGetUrl(remote, opts)
    return url === null ? null : parseRemoteUrl(url)
  }

  // ── mutations (nothing is absence — any non-zero exit throws) ─────────────

  /** `git fetch <remote> [refspec…]`. See {@link FetchOptions} for the flags. */
  fetch(
    remote: string,
    refspec?: string | string[] | undefined,
    opts: GitSyncCallOptions & FetchOptions = {},
  ): void {
    this.exec(v.fetch(remote, refspec, opts), opts)
  }

  /** `git fetch --multiple <remote>…`. See {@link FetchManyOptions}. */
  fetchMany(remotes: readonly string[], opts: GitSyncCallOptions & FetchManyOptions = {}): void {
    this.exec(v.fetchMany(remotes, opts), opts)
  }

  /**
   * `git pull --no-edit [--ff-only] [--no-ff] [--rebase|--no-rebase] [--autostash] [--quiet] [<remote> [<refspec>…]]`.
   */
  pull(
    remote?: string | undefined,
    refspec?: string | readonly string[] | undefined,
    opts: GitSyncCallOptions & PullOptions = {},
  ): void {
    this.exec(v.pull(remote, refspec, opts), opts)
  }

  /** Stage paths; `all` / `update` are `git add -A` / `-u`. */
  add(paths: string[], opts: GitSyncCallOptions & AddOptions = {}): void {
    this.exec(v.add(paths, opts), opts)
  }

  /**
   * Stop tracking `paths` and keep the files (`rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>`).
   */
  rmCached(paths: readonly string[], opts: GitSyncCallOptions & RmCachedOptions = {}): void {
    this.exec(v.rmCached(paths, opts), opts)
  }

  /**
   * Commit with an inline message, a message file or a stdin message (exactly
   * one). A failing hook throws. git writes hook output to stdout, which
   * `e.failure.detail` includes.
   */
  commit(opts: GitSyncCallOptions & CommitOptions): void {
    this.exec(v.commit(opts), opts)
  }

  /** `git config <key> <value>`, the write counterpart of {@link Git.configGet}. */
  configSet(key: string, value: string, opts: GitSyncCallOptions & ConfigSetOptions = {}): void {
    this.exec(v.configSet(key, value, opts), opts)
  }

  /** `git config [--<scope>] --add <key> <value>`: one more value, the others kept. */
  configAdd(key: string, value: string, opts: GitSyncCallOptions & ConfigSetOptions = {}): void {
    this.exec(v.configAdd(key, value, opts), opts)
  }

  /** `git config [--<scope>] --unset-all <key>`; `false` when the key was not set (exit 5). */
  configUnsetAll(key: string, opts: GitSyncCallOptions & ConfigSetOptions = {}): boolean {
    return this.exec(v.configUnsetAll(key, opts), opts)
  }

  /** `git init [path]`; `path` defaults to this client's `cwd`. */
  init(path?: string | undefined, opts: GitSyncCallOptions & InitOptions = {}): void {
    this.exec(v.init(path, opts), opts)
  }

  /**
   * `git clone [--depth n] [--branch ref] <url> [dest]`.
   *
   * Runs from this client's `cwd`, which is where a relative `dest`
   * resolves. The clone itself is not a repository operation, so a client
   * bound to a store with `gitDir` is the wrong client to clone with.
   */
  clone(
    url: string,
    dest?: string | undefined,
    opts: GitSyncCallOptions & CloneOptions = {},
  ): void {
    this.exec(v.clone(url, dest, opts), opts)
  }

  /**
   * Push one refspec or several, read into one result per ref. A rejected
   * ref comes back with a typed `rejection` rather than a throw, so check
   * `flag`; a failure that reaches no ref (an unknown remote, auth, network)
   * still throws. A {@link ForceLease} pins `--force-with-lease`, which means
   * "push only if the remote ref is still where I saw it";
   * `{forceWithLease: true}` is the unsafe bare flag. `{delete: true}`
   * deletes each refspec on the remote. See `push` in `verbs.ts`.
   */
  push(
    remote: string,
    refspec: string | readonly string[],
    opts: GitSyncCallOptions & PushOptions = {},
  ): PushReport {
    return this.exec(v.push(remote, refspec, opts), opts)
  }

  /** `git clean -f`, plus `-d` with `directories`. Ignored files are kept. */
  clean(opts: GitSyncCallOptions & CleanOptions = {}): void {
    this.exec(v.clean(opts), opts)
  }

  /** `git reset --hard <rev>`. */
  resetHard(rev: string, opts: GitSyncCallOptions = {}): void {
    this.exec(v.resetHard(rev), opts)
  }

  /**
   * `git reset --merge <rev> --`, as `merge --abort` resets: unmerged entries
   * go back too, and unstaged changes to files the reset need not touch stay.
   */
  resetMerge(rev: string, opts: GitSyncCallOptions = {}): void {
    this.exec(v.resetMerge(rev), opts)
  }

  /** Delete a local branch (`-d`, or `-D` with `{force: true}`). */
  deleteBranch(
    name: string,
    opts: GitSyncCallOptions & { force?: boolean | undefined } = {},
  ): void {
    this.exec(v.deleteBranch(name, opts), opts)
  }

  /**
   * Remove config section `name`; false when it was absent. See
   * `configRemoveSection` in `verbs.ts`.
   */
  configRemoveSection(name: string, opts: GitSyncCallOptions = {}): boolean {
    return this.exec(v.configRemoveSection(name), opts)
  }

  /** Delete `ref` only while it points at `expected`. See `deleteRef` in `verbs.ts`. */
  deleteRef(ref: string, opts: GitSyncCallOptions & { expected: string }): void {
    this.exec(v.deleteRef(ref, opts), opts)
  }

  /**
   * Point `ref` at `sha` only while it holds `oldSha` (`null`: only while it
   * does not exist). See `updateRef` in `verbs.ts`.
   */
  updateRef(ref: string, sha: string, opts: GitSyncCallOptions & UpdateRefOptions): void {
    this.exec(v.updateRef(ref, sha, opts), opts)
  }

  /**
   * `git worktree add [--detach] [-b|-B branch] <path> [startPoint]`.
   * `resetBranch` picks `-B`: create `branch`, or reset it if it exists.
   */
  worktreeAdd(path: string, opts: GitSyncCallOptions & WorktreeAddOptions = {}): void {
    this.exec(v.worktreeAdd(path, opts), opts)
  }

  /** `git worktree remove [--force] <path>`. A locked one needs `worktreeUnlock` first. */
  worktreeRemove(
    path: string,
    opts: GitSyncCallOptions & { force?: boolean | undefined } = {},
  ): void {
    this.exec(v.worktreeRemove(path, opts), opts)
  }

  /** `git worktree move [--force] <from> <to>`. */
  worktreeMove(
    from: string,
    to: string,
    opts: GitSyncCallOptions & WorktreeMoveOptions = {},
  ): void {
    this.exec(v.worktreeMove(from, to, opts), opts)
  }

  /** `git worktree unlock <path>`. */
  worktreeUnlock(path: string, opts: GitSyncCallOptions = {}): void {
    this.exec(v.worktreeUnlock(path), opts)
  }

  /** `git worktree lock [--reason=<text>] <path>`. */
  worktreeLock(path: string, opts: GitSyncCallOptions & WorktreeLockOptions = {}): void {
    this.exec(v.worktreeLock(path, opts), opts)
  }

  /**
   * `git worktree prune --verbose [--dry-run] [--expire=<time>]`: the records
   * of worktrees whose folder is gone, removed (or, with `dryRun`, that would be).
   */
  worktreePrune(opts: GitSyncCallOptions & WorktreePruneOptions = {}): PrunedWorktree[] {
    return this.exec(v.worktreePrune(opts), opts)
  }

  /** `git submodule update --init --recursive --checkout`, refusing `file` and `ext` URLs. See `submoduleUpdate` in verbs.ts. */
  submoduleUpdate(opts: GitSyncCallOptions = {}): void {
    this.exec(v.submoduleUpdate(), opts)
  }

  /** `git submodule sync [--recursive] [--quiet] [-- <paths>]`. */
  submoduleSync(opts: GitSyncCallOptions & SubmoduleSyncOptions = {}): void {
    this.exec(v.submoduleSync(opts), opts)
  }

  /** `git remote add <name> <url>`. */
  remoteAdd(name: string, url: string, opts: GitSyncCallOptions = {}): void {
    this.exec(v.remoteAdd(name, url), opts)
  }

  /**
   * `git remote set-head <remote> <branch> | --auto | --delete` — exactly one
   * of `branch`, `auto` or `delete`. See `remoteSetHead` in `verbs.ts`.
   */
  remoteSetHead(remote: string, opts: GitSyncCallOptions & RemoteSetHeadOptions): void {
    this.exec(v.remoteSetHead(remote, opts), opts)
  }

  /** `git remote set-branches [--add] <remote> <branch…>`; an empty list throws. */
  remoteSetBranches(
    remote: string,
    branches: string[],
    opts: GitSyncCallOptions & RemoteSetBranchesOptions = {},
  ): void {
    this.exec(v.remoteSetBranches(remote, branches, opts), opts)
  }

  /** `git gc [--auto] [--aggressive] [--prune=<date> | --no-prune] [--quiet]`. */
  gc(opts: GitSyncCallOptions & GcOptions = {}): void {
    this.exec(v.gc(opts), opts)
  }

  /** `git maintenance run [--auto] [--quiet] [--task=<task>…]`. */
  maintenanceRun(opts: GitSyncCallOptions & MaintenanceRunOptions = {}): void {
    this.exec(v.maintenanceRun(opts), opts)
  }

  // ── integration ───────────────────────────────────────────────────────────

  /**
   * Merge `ref` into the current branch. A conflict is a value, not a throw:
   * the outcome is `clean` or `conflict`. Git refusing to merge at all still
   * throws the classified failure.
   */
  merge(ref: string, opts: MergeOptions & GitSyncCallOptions = {}): MergeOutcome {
    return this.exec(v.merge(ref, opts), opts)
  }

  /** `git merge --abort`. Throws when no merge is in progress. */
  mergeAbort(opts: GitSyncCallOptions = {}): void {
    this.exec(v.mergeAbort(), opts)
  }

  /** Replay the current branch onto `onto`. Same outcome as {@link Git.merge}. */
  rebase(onto: string, opts: RebaseOptions & GitSyncCallOptions = {}): RebaseOutcome {
    return this.exec(v.rebase(onto, opts), opts)
  }

  /** `git rebase --abort`. Throws when no rebase is in progress. */
  rebaseAbort(opts: GitSyncCallOptions = {}): void {
    this.exec(v.rebaseAbort(), opts)
  }

  /** `git rebase --continue`, editor stubbed. May conflict again. */
  rebaseContinue(opts: GitSyncCallOptions = {}): RebaseOutcome {
    return this.exec(v.rebaseContinue(), opts)
  }

  /**
   * What merging `theirs` into `ours` would do — no index, no checkout, no
   * worktree. It is the cheap way to ask "would this conflict, and where". The
   * merged `tree` it returns is a real object you can build a commit from.
   */
  mergeTree(
    ours: string,
    theirs: string,
    opts: MergeTreeOptions & GitSyncCallOptions = {},
  ): MergeTreeOutcome {
    return this.exec(v.mergeTree(ours, theirs, opts), opts)
  }

  /**
   * `git ls-files -u`, parsed — which stages each conflicted path has, which
   * is what distinguishes both-modified from modify/delete. For the paths
   * alone, {@link Git.diffNameOnly} with `diffFilter: "U"` is cheaper.
   */
  lsFilesUnmerged(opts: GitSyncCallOptions = {}): UnmergedEntry[] {
    return this.exec(v.lsFilesUnmerged(), opts)
  }

  /**
   * Resolve conflicted `paths` to one side wholesale. An empty list returns
   * without running git. Silently does nothing for a path that is not
   * conflicted — see `checkoutSide` in `verbs.ts`.
   */
  checkoutSide(side: ConflictSide, paths: string[], opts: GitSyncCallOptions = {}): void {
    if (paths.length === 0) return
    this.exec(v.checkoutSide(side, paths), opts)
  }

  /** `git checkout [-f] [-b|-B <branch>] <ref>`. */
  checkout(ref: string, opts: CheckoutOptions & GitSyncCallOptions = {}): void {
    this.exec(v.checkout(ref, opts), opts)
  }

  /**
   * `git revert --no-edit [--no-commit] [-m <n>] <rev>`. A conflict throws and
   * leaves the revert in progress. See {@link revert} in `verbs.ts`.
   */
  revert(rev: string, opts: GitSyncCallOptions & RevertOptions = {}): void {
    this.exec(v.revert(rev, opts), opts)
  }

  /** `git revert --abort`. */
  revertAbort(opts: GitSyncCallOptions = {}): void {
    this.exec(v.revertAbort(), opts)
  }

  /** `git revert --quit`: forget a stopped revert, keeping the index and the tree. */
  revertQuit(opts: GitSyncCallOptions = {}): void {
    this.exec(v.revertQuit(), opts)
  }

  /** `git restore [--source=<rev>] [--staged] [--worktree] -- <paths>`. */
  restore(paths: readonly string[], opts: GitSyncCallOptions & RestoreOptions = {}): void {
    this.exec(v.restore(paths, opts), opts)
  }

  /** `git checkout-index [-f] [--prefix=<p>] (-a | -- <paths>)`. */
  checkoutIndex(
    paths?: readonly string[] | undefined,
    opts: GitSyncCallOptions & CheckoutIndexOptions = {},
  ): void {
    this.exec(v.checkoutIndex(paths, opts), opts)
  }

  // ── composed operations ───────────────────────────────────────────────────

  /**
   * `path`'s bytes at `rev`, exactly as stored (`git cat-file blob <rev>:<path>`),
   * or `null` when the rev does not resolve or does not hold a file there.
   * The path is from the repository root. Runs on the `bytesRunner`; see
   * {@link Git.rawBytes}.
   *
   * @experimental command-seam's bytes runners are experimental.
   */
  fileBytesAt(rev: string, path: string, opts: GitSyncCallOptions = {}): Buffer | null {
    const ran = this.argv(v.fileBytesAtArgv(rev, path), opts)
    return v.fileBytesAtResult(this.bytes().run(ran, this.runOpts(opts)), ran)
  }

  /**
   * Commit only `paths`, read literally (`commit [--author=<a>] -m <message>
   * -- <paths>` with `GIT_LITERAL_PATHSPECS=1`), so `*.md` is that file and
   * not a glob, and anything else staged stays staged. The paths are read
   * from this client's directory, as git reads them: from a subdirectory,
   * pass them relative to it, or use a client at {@link Git.topLevel} for
   * paths from the top level. Returns the new
   * commit's sha, from `rev-parse --verify --quiet HEAD`; a HEAD that names no
   * commit after it throws the classified git failure. An empty `paths`
   * throws a `TypeError`, as {@link Git.commit} does.
   */
  commitOnly(
    paths: string[],
    message: string,
    opts: GitSyncCallOptions & { author?: string | undefined } = {},
  ): string {
    const { author, ...call } = opts
    this.commit(literalPathspecs({ ...call, message, paths, author }))
    return this.headSha('typed-git: commitOnly: HEAD names no commit', call)
  }

  /**
   * HEAD's sha, where HEAD must name a commit: when it names none, the
   * classified `exit` failure carrying `none`. The Rust twin's `head_sha`.
   */
  private headSha(none: string, call: GitSyncCallOptions): string {
    return (
      this.resolveRef('HEAD', call) ??
      stateFailure(this.argv(v.resolveRef('HEAD').argv, call), none)
    )
  }

  /**
   * Revert one commit and commit the result. Returns the new commit's sha,
   * or `null` when `rev` changes no file (a merge, or an empty commit, and
   * nothing runs past {@link Git.commitPaths}) or reverting it changes
   * nothing (it was undone already; the revert is cleared with
   * `revert --quit`).
   *
   * It refuses, changing nothing, with a classified `exit` failure:
   * - when a merge, cherry-pick, revert, rebase or `git am` is under way, or
   *   a multi-commit sequence has stopped (`v.REVERT_ONLY_MARKERS`, read with
   *   one `rev-parse --git-path`);
   * - when anything at all is staged (`diff --no-relative --cached --quiet
   *   --ignore-submodules=none --ita-visible-in-index`), so a submodule
   *   commit and an intent-to-add entry count too.
   *
   * Then it runs `revert --no-edit --no-commit` and commits the whole index,
   * with no pathspec, so a path the revert follows through a later rename is
   * committed too. The commit passes `--allow-empty`: the staged check has
   * already found the index differs from HEAD, and older git (2.34, for one)
   * obeys `diff.ignoreSubmodules=all` in `commit` and calls a revert of a
   * submodule commit alone "nothing to commit". git itself refuses, changing nothing, when a file the
   * revert would touch has unstaged changes (exit 128); that failure is
   * thrown and the tree is left alone. When the revert stops on a conflict
   * (exit 1) or the commit fails, it rolls back with `reset --merge HEAD`,
   * which puts the index and the files the revert changed back as HEAD has
   * them (unmerged and re-created files included) and keeps unstaged changes
   * to other files, then `revert --quit`, and throws that failure. When the
   * reset itself fails, as it does over unstaged changes to a file the revert
   * changed (a pre-commit hook's edit), `revert --quit` is not run, and the
   * reset's failure is thrown (its real exit code, 128), with a message that
   * names the step that failed first and the reset, and says to restore the
   * files the reset names (`git restore <path>`) and then run
   * `git revert --abort`. `git stash` is no way out: it clears the revert.
   */
  revertOnly(
    rev: string,
    message: string,
    opts: GitSyncCallOptions & { author?: string | undefined } = {},
  ): string | null {
    const { author, ...call } = opts
    if (this.commitPaths(rev, call).length === 0) return null
    const marker = v.underWayMarker(this.gitPaths(v.REVERT_ONLY_MARKERS, call).map(existsSync))
    if (marker !== undefined) {
      v.refuseUnderWay(this.argv(v.gitPaths(v.REVERT_ONLY_MARKERS).argv, call), marker)
    }
    const index = { ...call, ...v.REVERT_ONLY_INDEX }
    if (this.hasStagedChanges(index)) {
      v.refuseStaged(this.argv(v.hasStagedChanges(v.REVERT_ONLY_INDEX).argv, call))
    }
    try {
      this.revert(rev, { ...call, noCommit: true })
    } catch (error) {
      if (v.revertLeftChanges(error)) this.rollBackRevert(error, call)
      throw error
    }
    if (!this.hasStagedChanges(index)) {
      this.revertQuit(call)
      return null
    }
    try {
      this.commit({ ...call, message, author, allowEmpty: true })
    } catch (error) {
      this.rollBackRevert(error, call)
      throw error
    }
    return this.headSha('typed-git: revertOnly: HEAD names no commit', call)
  }

  /**
   * Undo a stopped or uncommitted revert after `original` failed:
   * `reset --merge HEAD`, then `revert --quit`. When the reset fails, the
   * revert is left for `git revert --abort` and `v.rollbackFailed` throws
   * the reset's failure, naming `original` too, in place of `original`.
   */
  private rollBackRevert(original: unknown, call: GitSyncCallOptions): void {
    const reset = this.try.resetMerge('HEAD', call)
    if (!reset.ok) v.rollbackFailed(original, reset.error)
    this.try.revertQuit(call)
  }

  /**
   * Where the current branch pushes and pulls (`branch.<name>.remote` and
   * `branch.<name>.merge`), or `null` when HEAD is detached or either is unset.
   */
  upstreamOfHead(opts: GitSyncCallOptions = {}): Upstream | null {
    const branch = this.currentBranch(opts)
    if (branch === null) return null
    const remote = this.configGet(`branch.${branch}.remote`, opts)
    const merge = this.configGet(`branch.${branch}.merge`, opts)
    return remote === null || merge === null ? null : { remote, merge }
  }

  /**
   * Push HEAD to the current branch's upstream (`push <remote> HEAD:<merge>`)
   * with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails rather than
   * waiting on a prompt. `null` when there is no upstream
   * ({@link Git.upstreamOfHead}); otherwise the {@link PushReport}, in which
   * a rejected ref is a value.
   */
  pushUpstream(opts: GitSyncCallOptions & PushOptions = {}): PushReport | null {
    const upstream = this.upstreamOfHead(opts)
    if (upstream === null) return null
    const env = { ...opts.env, GIT_TERMINAL_PROMPT: '0' }
    return this.push(upstream.remote, `HEAD:${upstream.merge}`, { ...opts, env })
  }

  /**
   * Clone `url` into `dest` (from this client's cwd), at `ref` when given: a
   * branch, a tag or a commit sha. A ref is tried as a shallow clone first
   * (`clone --depth 1 --branch <ref>`); when git refuses that, as it does for
   * a sha, it clones in full and checks out `ref` (`checkout <ref> --`, so a
   * name that is no ref is refused rather than read as a path). `dest` must
   * not exist, or be empty. A `ref` that starts with `-` throws a `TypeError`
   * before anything is cloned. A client bound to a repository (`gitDir`,
   * `workTree`) clones and checks out without that binding, so the bound
   * repository is never touched.
   */
  cloneAtRef(
    url: string,
    dest: string,
    ref?: string | undefined,
    opts: GitSyncCallOptions = {},
  ): void {
    const free = this.unboundAt(this.cwd)
    if (ref !== undefined) {
      positional('cloneAtRef', 'ref', ref)
      try {
        free.clone(url, dest, { ...opts, quiet: true, depth: 1, branch: ref })
        return
      } catch (error) {
        if (!refused(error)) throw error
      }
    }
    free.clone(url, dest, { ...opts, quiet: true })
    if (ref !== undefined) this.unboundAt(resolve(this.cwd, dest)).checkout(ref, opts)
  }

  /**
   * Put this checkout on `origin`'s `ref` (its HEAD when omitted), discarding
   * local changes: `fetch --depth 1 origin <ref>`, or a full fetch when git
   * refuses the shallow one, then `checkout --force FETCH_HEAD --`. HEAD is
   * detached afterwards. For a cache over someone else's repository, where
   * nothing local is worth keeping. A sha must be a full one: git fetches no
   * abbreviated sha.
   */
  refreshToRef(ref: string = 'HEAD', opts: GitSyncCallOptions = {}): void {
    try {
      this.fetch('origin', ref, { ...opts, quiet: true, depth: 1 })
    } catch (error) {
      if (!refused(error)) throw error
      this.fetch('origin', ref, { ...opts, quiet: true })
    }
    this.checkout('FETCH_HEAD', { ...opts, force: true })
  }

  /**
   * `url` at `ref` in `dest`: {@link Git.cloneAtRef} when `dest` holds no
   * `.git`, else {@link Git.refreshToRef} there. Calling it twice with the
   * same arguments leaves the same tree, and the second call fetches only
   * what the first did not. Give a sha in full: the first call takes an
   * abbreviated one, and the second, which fetches it, throws. A checkout whose HEAD names no commit afterwards
   * throws the classified git failure. A client bound to a repository works
   * on `dest` without that binding.
   */
  cachedCheckout(
    url: string,
    dest: string,
    ref?: string | undefined,
    opts: GitSyncCallOptions = {},
  ): CachedCheckout {
    const dir = resolve(this.cwd, dest)
    const existing = existsSync(join(dir, '.git'))
    const at = this.unboundAt(dir)
    if (existing) at.refreshToRef(ref, opts)
    else this.cloneAtRef(url, dir, ref, opts)
    const sha = at.headSha(`typed-git: cachedCheckout: ${dir} has no HEAD commit`, opts)
    return { sha, cloned: !existing }
  }

  /**
   * A worktree at `<base>/<id>` on `branch`, and its path. A relative `base`
   * is read from this client's cwd; it is created when missing. `branch` is
   * created from HEAD, or checked out when it exists. A path that already
   * exists is returned as it is, unchecked: ask {@link Git.worktreeIsHealthy}.
   * `id` must be one folder name.
   */
  worktreeCreate(
    base: string,
    branch: string,
    id: string,
    opts: GitSyncCallOptions & Pick<WorktreeAddOptions, 'hooksPath'> = {},
  ): string {
    const dir = resolve(this.cwd, base)
    const path = join(dir, worktreeId(id))
    if (existsSync(path)) return path
    mkdirSync(dir, { recursive: true })
    if (this.branchExists(branch, opts)) this.worktreeAdd(path, { ...opts, startPoint: branch })
    else this.worktreeAdd(path, { ...opts, branch })
    return path
  }

  /**
   * True when `path` exists, is the top of a git work tree, and its HEAD
   * names a commit. A folder whose `.git` link is broken is not healthy even
   * when it sits inside another checkout, whose work tree git would find
   * instead. The HEAD check is soft: a worktree whose HEAD cannot be read
   * (its record pruned) is `false`, not a throw. A client bound to a
   * repository asks about `path` without that binding.
   *
   * git's top level and `path` are compared as the operating system's real
   * paths (`realpathSync.native`), so a Windows 8.3 short name such as
   * `RUNNER~1` matches the long name git prints, as the Rust twin's
   * `canonicalize` does. Node's own `realpathSync` keeps a short name.
   */
  worktreeIsHealthy(path: string, opts: GitSyncCallOptions = {}): boolean {
    const dir = resolve(this.cwd, path)
    if (!existsSync(dir)) return false
    const at = this.unboundAt(dir)
    const top = at.topLevel(opts)
    if (top === null || realpathSync.native(top) !== realpathSync.native(dir)) return false
    return at.soft.hasHistory(opts)
  }

  /**
   * `worktree remove --force <path>`, which discards the worktree's
   * uncommitted changes; nothing when `path` does not exist. The branch is
   * kept.
   */
  worktreeDiscard(path: string, opts: GitSyncCallOptions = {}): void {
    if (!existsSync(resolve(this.cwd, path))) return
    this.worktreeRemove(path, { ...opts, force: true })
  }
}
