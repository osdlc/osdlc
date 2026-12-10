/**
 * The backend interface: what `AsyncGit` calls, and what you replace when git
 * should not run as a subprocess.
 *
 * A backend takes a {@link GitRequest}, a plain, serializable description of
 * one git operation, and returns its typed result. The request is not argv on
 * purpose. argv is a CLI detail, and a backend built on a pure-JavaScript git
 * has no argv to receive. Describing the operation, not the command line, lets
 * the same client work with either.
 *
 * It also means a request can be logged, queued, or replayed as data. The
 * exceptions are `raw` and `rawBytes`, which are argv by definition. A non-CLI
 * backend rejects them with {@link UnsupportedRequest}.
 *
 * The interface is experimental: `GitBackend`, `GitRequest`, `GitResults` and
 * `partialBackend`. Each new verb adds a request kind, which breaks a backend
 * written as an exhaustive switch. Such a change can land in a minor release.
 * `cliBackend` and `AsyncGit` are stable.
 */

import {
  spawnRunnerAsync,
  spawnRunnerBytesAsync,
  type AsyncBytesCommandRunner,
  type AsyncCommandRunner,
  type AsyncCommandRunOptions,
  type CommandResult,
} from '@osdlc/command-seam'

import { UnsupportedRequest } from './failure.ts'
import { withoutRepositoryEnv } from './repository-vars.ts'
import { versionedVerb } from './features.ts'
import {
  pinnedGitVersion,
  probeGitVersionAsync,
  versionVerb,
  type GitVersion,
} from './git-version.ts'
import * as v from './verbs.ts'
import {
  bytesRunnerFor,
  gate,
  gateBytes,
  configPrefix,
  mergeEnv,
  repoPrefix,
  type GitConfigEntry,
  type GitEnv,
  type AddOptions,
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
  type LogOnelineOptions,
  type ShortShaOptions,
  type RestoreOptions,
  type RevertOptions,
  type StatusReport,
  type StatusReportOptions,
  type AheadBehind,
  type CherryEntry,
  type CommitTreeOptions,
  type HashObjectOptions,
  type MktreeEntry,
  type UpdateRefOptions,
  type CheckoutOptions,
  type CloneOptions,
  type CommitOptions,
  type ConfigGetOptions,
  type ConfigSetOptions,
  type ConflictSide,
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
  type GcOptions,
  type GitVerb,
  type GrepOptions,
  type InitOptions,
  type LogOptions,
  type IgnoreMatch,
  type AttrValue,
  type LsFilesOptions,
  type LsRemoteOptions,
  type LsTreeOptions,
  type MergeOptions,
  type MergeOutcome,
  type MergeTreeOptions,
  type MergeTreeOutcome,
  type NumstatEntry,
  type PushOptions,
  type PushReport,
  type RemoteSetBranchesOptions,
  type RemoteSetHeadOptions,
  type WorktreeAddOptions,
  type RebaseOptions,
  type RebaseOutcome,
  type RemoteGetUrlOptions,
  type RemoteRef,
  type CleanOptions,
  type DiffCheckOptions,
  type DiffCheckResult,
  type StatusEntriesOptions,
  type StatusEntry,
  type StatusPorcelainOptions,
  type TreeEntry,
  type IndexSubmodule,
  type TaggedFile,
  type UnmergedEntry,
  type Worktree,
  type WorktreeMoveOptions,
} from './verbs.ts'

/** Per-call concerns that are not part of the operation itself. */
export interface GitCallOptions {
  /**
   * Time limit for the call. A backend that cannot enforce one may ignore it.
   * Without it `cliBackend`'s own `timeoutMs` applies, and without that there
   * is no limit; the default async runner has no output cap either. An invalid value throws (sync) or rejects (async), as in command-seam:
   * `RangeError` for 0, a negative value or `NaN`; `TypeError` for a
   * non-number.
   */
  timeoutMs?: number | undefined
  /** Cancels the call while it runs, where the backend supports it. */
  signal?: AbortSignal | undefined
  /**
   * Entries merged over the parent environment for this call only, over the
   * backend's. An `undefined` value removes that variable from git's
   * environment. It is a call option, not part of the request, like
   * `timeoutMs`: it describes how the command runs, not which operation was
   * asked for.
   */
  env?: GitEnv | undefined
  /**
   * `-c <key>=<value>` settings for this call only, after the backend's, so
   * a call's entry wins for the same key. A backend that is not the CLI may
   * ignore them. See `configPrefix` in `verbs.ts`.
   */
  config?: readonly GitConfigEntry[] | undefined
  /**
   * Run git as its own process-group leader, so a timeout or an abort kills
   * the processes git started too (a hook, a credential helper, `ssh`).
   * POSIX only; see command-seam's `processGroup`. The group no longer gets
   * the terminal's Ctrl-C. A backend that cannot do it may ignore it.
   */
  processGroup?: boolean | undefined
  /**
   * Kill git's whole process tree when the call is stopped, on POSIX and on
   * Windows. See command-seam's `killTree`. A backend that cannot do it may
   * ignore it.
   */
  killTree?: boolean | undefined
  /**
   * Cap on each output stream, in bytes. Past it the runner kills the child
   * and the call throws (sync) or rejects (async) with the classified failure, so
   * cut-short output is never read as an answer. A backend that cannot
   * enforce it may ignore it. Without it the async runner has no cap and the
   * sync runner caps at 256 MB.
   */
  maxOutputBytes?: number | undefined
}

/**
 * One git operation, described rather than invoked.
 *
 * Optional fields are spelled `?: T | undefined` rather than `?: T`: a request
 * is normally built by spreading a caller's options, and under
 * `exactOptionalPropertyTypes` a present-but-undefined property is not the
 * same as an absent one. Both mean "not given" here.
 *
 * @experimental Each new verb adds a kind, in a minor release.
 */
export type GitRequest =
  // The git the backend runs. `cliBackend` answers it from `git --version`,
  // probed once per runner.
  | { kind: 'version' }
  | { kind: 'showAtRev'; rev: string; relPath: string }
  | { kind: 'showAtRevChecked'; rev: string; relPath: string }
  | { kind: 'revParse'; args: string[] }
  | { kind: 'resolveRef'; ref: string }
  | { kind: 'headRef' }
  // `topLevel` / `gitCommonDir` are their own kinds rather than a `revParse`
  // with fixed args because they answer a different question: for them a
  // non-repository is an answer (`null`), and for `revParse` it is a failure.
  | { kind: 'topLevel' }
  | { kind: 'gitCommonDir' }
  | { kind: 'gitDir' }
  | { kind: 'symbolicRef'; ref: string }
  | { kind: 'currentBranch' }
  | ({ kind: 'statusPorcelain' } & StatusPorcelainOptions)
  | ({ kind: 'statusEntries' } & StatusEntriesOptions)
  | { kind: 'branches'; pattern?: string | undefined }
  | { kind: 'worktrees' }
  | { kind: 'mergeBase'; a: string; b: string }
  | { kind: 'logSubject'; ref: string }
  | ({ kind: 'configGet'; key: string } & ConfigGetOptions)
  | ({ kind: 'configGetAll'; key: string } & ConfigGetOptions)
  | ({ kind: 'configGetBool'; key: string } & ConfigGetOptions)
  | { kind: 'objectExists'; rev: string }
  | ({ kind: 'lsRemote'; remote: string; pattern?: string | undefined } & LsRemoteOptions)
  | { kind: 'checkIgnore'; relPaths: string[] }
  | { kind: 'checkIgnoreVerbose'; relPaths: string[] }
  | { kind: 'checkAttr'; attrs: string[]; relPaths: string[] }
  | { kind: 'isAncestor'; a: string; b: string }
  | { kind: 'aheadBehind'; base: string; tip: string }
  | { kind: 'cherry'; upstream: string; head?: string | undefined }
  | ({ kind: 'commitTree'; tree: string } & CommitTreeOptions)
  | ({ kind: 'hashObject'; content: string } & HashObjectOptions)
  | { kind: 'mktree'; entries: readonly MktreeEntry[] }
  | { kind: 'readTree'; rev: string }
  | { kind: 'writeTree' }
  // These requests reuse their verb's options type rather than restating its
  // fields. The option types live in `verbs.ts` beside the argv they build,
  // and a copy written out by hand would drift from it.
  | ({ kind: 'lsFiles' } & LsFilesOptions)
  | { kind: 'lsFilesTagged' }
  | { kind: 'submodules' }
  | ({ kind: 'forEachRef'; pattern: string | string[] } & ForEachRefOptions)
  | ({ kind: 'diffNameOnly' } & DiffNameOnlyOptions)
  | ({ kind: 'diffStat' } & DiffStatOptions)
  | ({ kind: 'diffCheck' } & DiffCheckOptions)
  | ({ kind: 'hasStagedChanges' } & v.HasStagedChangesOptions)
  | ({ kind: 'diffNameStatus' } & DiffNameStatusOptions)
  | ({ kind: 'log' } & LogOptions)
  | ({ kind: 'lsTree'; rev: string } & LsTreeOptions)
  | ({ kind: 'diffTree'; rev: string } & DiffTreeOptions)
  | ({ kind: 'diffTreeNumstat'; rev: string } & DiffTreeOptions)
  | ({ kind: 'grep'; pattern: string } & GrepOptions)
  | ({ kind: 'diffText'; rev?: string | undefined } & DiffTextOptions)
  | ({ kind: 'diffAddedFile'; relPath: string } & DiffAddedFileOptions)
  | ({ kind: 'diffNoIndex'; a: string; b: string } & DiffNoIndexOptions)
  | ({
      kind: 'fetch'
      remote: string
      refspec?: string | string[] | undefined
    } & FetchOptions)
  | ({ kind: 'fetchMany'; remotes: readonly string[] } & FetchManyOptions)
  | ({ kind: 'add'; paths: string[] } & AddOptions)
  | ({ kind: 'commit' } & CommitOptions)
  | ({ kind: 'configSet'; key: string; value: string } & ConfigSetOptions)
  | { kind: 'configRemoveSection'; name: string }
  | ({ kind: 'init'; path?: string | undefined } & InitOptions)
  | ({ kind: 'clone'; url: string; dest?: string | undefined } & CloneOptions)
  | ({ kind: 'push'; remote: string; refspec: string | readonly string[] } & PushOptions)
  | { kind: 'resetHard'; rev: string }
  | { kind: 'resetMerge'; rev: string }
  | ({ kind: 'clean' } & CleanOptions)
  | { kind: 'deleteBranch'; name: string; force?: boolean | undefined }
  | { kind: 'deleteRef'; ref: string; expected: string }
  | ({ kind: 'updateRef'; ref: string; sha: string } & UpdateRefOptions)
  | ({ kind: 'worktreeAdd'; path: string } & WorktreeAddOptions)
  | { kind: 'worktreeRemove'; path: string; force?: boolean | undefined }
  | ({ kind: 'worktreeMove'; from: string; to: string } & WorktreeMoveOptions)
  | { kind: 'worktreeUnlock'; path: string }
  | ({ kind: 'worktreePrune' } & WorktreePruneOptions)
  | { kind: 'submoduleUpdate' }
  | ({ kind: 'merge'; ref: string } & MergeOptions)
  | { kind: 'mergeAbort' }
  | ({ kind: 'rebase'; onto: string } & RebaseOptions)
  | { kind: 'rebaseAbort' }
  | { kind: 'rebaseContinue' }
  | ({ kind: 'mergeTree'; ours: string; theirs: string } & MergeTreeOptions)
  | { kind: 'lsFilesUnmerged' }
  | { kind: 'checkoutSide'; side: ConflictSide; paths: string[] }
  | ({ kind: 'checkout'; ref: string } & CheckoutOptions)
  | { kind: 'remotes' }
  | ({ kind: 'remoteGetUrl'; name: string } & RemoteGetUrlOptions)
  | ({ kind: 'remoteGetUrls'; name: string } & RemoteGetUrlOptions)
  | { kind: 'remoteHead'; remote: string }
  | { kind: 'remoteAdd'; name: string; url: string }
  | ({ kind: 'remoteSetHead'; remote: string } & RemoteSetHeadOptions)
  | ({ kind: 'remoteSetBranches'; remote: string; branches: string[] } & RemoteSetBranchesOptions)
  | ({ kind: 'gc' } & GcOptions)
  | ({ kind: 'statusReport' } & StatusReportOptions)
  | { kind: 'gitPath'; name: string }
  | { kind: 'gitPaths'; names: readonly string[] }
  | ({ kind: 'revert'; rev: string } & RevertOptions)
  | { kind: 'revertAbort' }
  | { kind: 'revertQuit' }
  | ({ kind: 'restore'; paths: readonly string[] } & RestoreOptions)
  | { kind: 'commitPaths'; rev: string }
  | ({ kind: 'shortSha'; rev: string } & ShortShaOptions)
  | ({ kind: 'logOneline' } & LogOnelineOptions)
  | { kind: 'objectFormat' }
  | ({ kind: 'hashObjectFile'; path: string } & HashObjectFileOptions)
  | ({ kind: 'configAdd'; key: string; value: string } & ConfigSetOptions)
  | ({ kind: 'configUnsetAll'; key: string } & ConfigSetOptions)
  | ({ kind: 'configGetRegexp'; pattern: string } & ConfigGetOptions)
  | ({ kind: 'worktreeLock'; path: string } & WorktreeLockOptions)
  | ({ kind: 'revListCount' } & RevSelection)
  | ({ kind: 'reflog'; ref?: string | undefined } & ReflogOptions)
  | ({ kind: 'checkoutIndex'; paths?: readonly string[] | undefined } & CheckoutIndexOptions)
  | ({
      kind: 'pull'
      remote?: string | undefined
      refspec?: string | readonly string[] | undefined
    } & PullOptions)
  | ({ kind: 'maintenanceRun' } & MaintenanceRunOptions)
  | ({ kind: 'submoduleSync' } & SubmoduleSyncOptions)
  | { kind: 'mergeBaseIndependent'; revs: readonly string[] }
  | { kind: 'mergeBaseOctopus'; revs: readonly string[] }
  | ({ kind: 'rmCached'; paths: readonly string[] } & RmCachedOptions)
  | { kind: 'remotesWithUrls' }
  | { kind: 'raw'; argv: string[]; input?: string | undefined; checked?: boolean | undefined }
  // `raw` with stdout kept as the bytes git wrote.
  | { kind: 'rawBytes'; argv: string[]; input?: string | undefined; checked?: boolean | undefined }

/**
 * The result type each request kind resolves to.
 *
 * @experimental It grows with {@link GitRequest}.
 */
export interface GitResults {
  version: GitVersion
  showAtRev: string | null
  showAtRevChecked: string
  revParse: string | null
  resolveRef: string | null
  headRef: string | null
  topLevel: string | null
  gitCommonDir: string | null
  gitDir: string | null
  symbolicRef: string | null
  currentBranch: string | null
  statusPorcelain: string[]
  statusEntries: StatusEntry[]
  branches: string[]
  worktrees: Worktree[]
  mergeBase: string | null
  logSubject: string | null
  configGet: string | null
  configGetAll: string[]
  configGetBool: boolean | null
  objectExists: boolean
  lsRemote: RemoteRef[]
  checkIgnore: Set<string>
  checkIgnoreVerbose: IgnoreMatch[]
  checkAttr: AttrValue[]
  isAncestor: boolean
  aheadBehind: AheadBehind
  cherry: CherryEntry[]
  commitTree: string
  hashObject: string
  mktree: string
  readTree: void
  writeTree: string
  lsFiles: string[]
  lsFilesTagged: TaggedFile[]
  submodules: IndexSubmodule[]
  forEachRef: string[]
  diffNameOnly: string[]
  diffStat: string
  diffCheck: DiffCheckResult
  hasStagedChanges: boolean
  diffNameStatus: DiffEntry[]
  log: string
  lsTree: TreeEntry[]
  diffTree: DiffEntry[]
  diffTreeNumstat: NumstatEntry[]
  grep: string[]
  diffText: string
  diffAddedFile: string
  diffNoIndex: string
  fetch: void
  fetchMany: void
  add: void
  commit: void
  configSet: void
  configRemoveSection: boolean
  init: void
  clone: void
  push: PushReport
  resetHard: void
  resetMerge: void
  clean: void
  deleteBranch: void
  deleteRef: void
  updateRef: void
  worktreeAdd: void
  worktreeRemove: void
  worktreeMove: void
  worktreeUnlock: void
  worktreePrune: PrunedWorktree[]
  submoduleUpdate: void
  merge: MergeOutcome
  mergeAbort: void
  rebase: RebaseOutcome
  rebaseAbort: void
  rebaseContinue: RebaseOutcome
  mergeTree: MergeTreeOutcome
  lsFilesUnmerged: UnmergedEntry[]
  checkoutSide: void
  checkout: void
  remotes: string[]
  remoteGetUrl: string | null
  remoteGetUrls: string[]
  remoteHead: string | null
  remoteAdd: void
  remoteSetHead: void
  remoteSetBranches: void
  gc: void
  raw: CommandResult
  rawBytes: CommandResult<Buffer>
  statusReport: StatusReport
  gitPath: string
  gitPaths: string[]
  revert: void
  revertAbort: void
  revertQuit: void
  restore: void
  commitPaths: string[]
  shortSha: string | null
  logOneline: string[]
  objectFormat: ObjectFormat
  hashObjectFile: string
  configAdd: void
  configUnsetAll: boolean
  configGetRegexp: ConfigEntry[]
  worktreeLock: void
  revListCount: number
  reflog: ReflogEntry[]
  checkoutIndex: void
  pull: void
  maintenanceRun: void
  submoduleSync: void
  mergeBaseIndependent: string[]
  mergeBaseOctopus: string | null
  rmCached: void
  remotesWithUrls: RemoteUrls[]
}

/** Every request kind, as a union of string literals. */
export type GitRequestKind = GitRequest['kind']

/**
 * Where git actually happens. Implement this to drive the client with
 * something other than the `git` CLI.
 *
 * A request resolves to its value — including the absence value (`null`,
 * `[]`, `false`) for a state the verb declares absent, such as an unset
 * config key. It rejects with the classified failure — or whatever error the backend
 * considers equivalent — when git failed rather than answered.
 *
 * The git version check is `cliBackend`'s: it probes `git --version` before
 * a request whose verb needs a newer git (see `features.ts`) and rejects with
 * the `unsupported-git` failure when the git is too old. Another backend has
 * no git version to check, so it gets every request and decides itself. It
 * may reject one with that same failure, or with {@link UnsupportedRequest}.
 *
 * @experimental New request kinds land in minor releases. Use
 * {@link partialBackend} rather than an exhaustive switch.
 */
export interface GitBackend {
  execute<R extends GitRequest>(
    cwd: string,
    request: R,
    opts?: GitCallOptions,
  ): Promise<GitResults[R['kind']]>
  /**
   * This backend without its repository binding (`cliBackend`'s `gitDir` and
   * `workTree`, and every one of `REPOSITORY_VARS` unset in its `env`), with
   * everything else kept. The client's composed helpers that act on another
   * folder (`worktreeIsHealthy`, `cloneAtRef`, `cachedCheckout`) run through
   * it. A backend that leaves it out is used as it is.
   */
  withoutRepository?(): GitBackend
  /**
   * The argv this backend would run for a verb's `argv` under `opts`: with
   * its repository binding and `-c` settings in front. The client names it
   * in a failure it raises itself, as `Git` does. A backend that leaves it
   * out has the verb's own argv named.
   */
  argvFor?(argv: string[], opts?: GitCallOptions): string[]
}

/** Translate a request into the CLI verb that performs it. */
function toVerb(request: Exclude<GitRequest, { kind: 'rawBytes' }>): GitVerb<unknown> {
  switch (request.kind) {
    case 'version':
      return versionVerb()
    case 'showAtRev':
      return v.showAtRev(request.rev, request.relPath)
    case 'showAtRevChecked':
      return v.showAtRevChecked(request.rev, request.relPath)
    case 'revParse':
      return v.revParse(...request.args)
    case 'resolveRef':
      return v.resolveRef(request.ref)
    case 'headRef':
      return v.headRef()
    case 'topLevel':
      return v.topLevel()
    case 'gitCommonDir':
      return v.gitCommonDir()
    case 'gitDir':
      return v.gitDir()
    case 'symbolicRef':
      return v.symbolicRef(request.ref)
    case 'currentBranch':
      return v.currentBranch()
    case 'statusPorcelain':
      return v.statusPorcelain(request)
    case 'statusEntries':
      return v.statusEntries(request)
    case 'branches':
      return v.branches(request.pattern)
    case 'worktrees':
      return v.worktrees()
    case 'mergeBase':
      return v.mergeBase(request.a, request.b)
    case 'logSubject':
      return v.logSubject(request.ref)
    case 'configGet':
      return v.configGet(request.key, request)
    case 'configGetAll':
      return v.configGetAll(request.key, request)
    case 'configGetBool':
      return v.configGetBool(request.key, request)
    case 'objectExists':
      return v.objectExists(request.rev)
    case 'lsRemote':
      return v.lsRemote(request.remote, request.pattern, request)
    case 'isAncestor':
      return v.isAncestor(request.a, request.b)
    case 'aheadBehind':
      return v.aheadBehind(request.base, request.tip)
    case 'cherry':
      return v.cherry(request.upstream, request.head)
    case 'commitTree':
      return v.commitTree(request.tree, request)
    case 'hashObject':
      return v.hashObject(request.content, request)
    case 'mktree':
      return v.mktree(request.entries)
    case 'readTree':
      return v.readTree(request.rev)
    case 'writeTree':
      return v.writeTree()
    case 'checkIgnore':
      return v.checkIgnore(request.relPaths)
    case 'checkIgnoreVerbose':
      return v.checkIgnoreVerbose(request.relPaths)
    case 'checkAttr':
      return v.checkAttr(request.attrs, request.relPaths)
    case 'lsFiles':
      return v.lsFiles(request)
    case 'lsFilesTagged':
      return v.lsFilesTagged()
    case 'submodules':
      return v.submodules()
    case 'forEachRef':
      return v.forEachRef(request.pattern, request)
    case 'diffNameOnly':
      return v.diffNameOnly(request)
    case 'diffStat':
      return v.diffStat(request)
    case 'diffCheck':
      return v.diffCheck(request)
    case 'hasStagedChanges':
      return v.hasStagedChanges(request)
    case 'diffNameStatus':
      return v.diffNameStatus(request)
    case 'log':
      return v.log(request)
    case 'lsTree':
      return v.lsTree(request.rev, request)
    case 'diffTree':
      return v.diffTree(request.rev, request)
    case 'diffTreeNumstat':
      return v.diffTreeNumstat(request.rev, request)
    case 'grep':
      return v.grep(request.pattern, request)
    case 'diffText':
      return v.diffText(request.rev, request)
    case 'diffAddedFile':
      return v.diffAddedFile(request.relPath, request)
    case 'diffNoIndex':
      return v.diffNoIndex(request.a, request.b, request)
    case 'fetch':
      return v.fetch(request.remote, request.refspec, request)
    case 'fetchMany':
      return v.fetchMany(request.remotes, request)
    case 'add':
      return v.add(request.paths, request)
    case 'commit':
      return v.commit(request)
    case 'configSet':
      return v.configSet(request.key, request.value, request)
    case 'configRemoveSection':
      return v.configRemoveSection(request.name)
    case 'init':
      return v.init(request.path, request)
    case 'clone':
      return v.clone(request.url, request.dest, request)
    case 'push':
      return v.push(request.remote, request.refspec, request)
    case 'resetHard':
      return v.resetHard(request.rev)
    case 'resetMerge':
      return v.resetMerge(request.rev)
    case 'clean':
      return v.clean(request)
    case 'deleteBranch':
      return v.deleteBranch(request.name, { force: request.force })
    case 'deleteRef':
      return v.deleteRef(request.ref, { expected: request.expected })
    case 'updateRef':
      return v.updateRef(request.ref, request.sha, request)
    case 'worktreeAdd':
      return v.worktreeAdd(request.path, request)
    case 'worktreeRemove':
      return v.worktreeRemove(request.path, { force: request.force })
    case 'worktreeMove':
      return v.worktreeMove(request.from, request.to, request)
    case 'worktreeUnlock':
      return v.worktreeUnlock(request.path)
    case 'worktreePrune':
      return v.worktreePrune(request)
    case 'submoduleUpdate':
      return v.submoduleUpdate()
    case 'merge':
      return v.merge(request.ref, request)
    case 'mergeAbort':
      return v.mergeAbort()
    case 'rebase':
      return v.rebase(request.onto, request)
    case 'rebaseAbort':
      return v.rebaseAbort()
    case 'rebaseContinue':
      return v.rebaseContinue()
    case 'mergeTree':
      return v.mergeTree(request.ours, request.theirs, request)
    case 'lsFilesUnmerged':
      return v.lsFilesUnmerged()
    case 'checkoutSide':
      return v.checkoutSide(request.side, request.paths)
    case 'checkout':
      return v.checkout(request.ref, request)
    case 'remotes':
      return v.remotes()
    case 'remoteGetUrl':
      return v.remoteGetUrl(request.name, request)
    case 'remoteGetUrls':
      return v.remoteGetUrls(request.name, request)
    case 'remoteHead':
      return v.remoteHead(request.remote)
    case 'remoteAdd':
      return v.remoteAdd(request.name, request.url)
    case 'remoteSetHead':
      return v.remoteSetHead(request.remote, request)
    case 'remoteSetBranches':
      return v.remoteSetBranches(request.remote, request.branches, request)
    case 'gc':
      return v.gc(request)
    case 'statusReport':
      return v.statusReport(request)
    case 'gitPath':
      return v.gitPath(request.name)
    case 'gitPaths':
      return v.gitPaths(request.names)
    case 'revert':
      return v.revert(request.rev, request)
    case 'revertAbort':
      return v.revertAbort()
    case 'revertQuit':
      return v.revertQuit()
    case 'restore':
      return v.restore(request.paths, request)
    case 'commitPaths':
      return v.commitPaths(request.rev)
    case 'shortSha':
      return v.shortSha(request.rev, request)
    case 'logOneline':
      return v.logOneline(request)
    case 'objectFormat':
      return v.objectFormat()
    case 'hashObjectFile':
      return v.hashObjectFile(request.path, request)
    case 'configAdd':
      return v.configAdd(request.key, request.value, request)
    case 'configUnsetAll':
      return v.configUnsetAll(request.key, request)
    case 'configGetRegexp':
      return v.configGetRegexp(request.pattern, request)
    case 'worktreeLock':
      return v.worktreeLock(request.path, request)
    case 'revListCount':
      return v.revListCount(request)
    case 'reflog':
      return v.reflog(request.ref, request)
    case 'checkoutIndex':
      return v.checkoutIndex(request.paths, request)
    case 'pull':
      return v.pull(request.remote, request.refspec, request)
    case 'maintenanceRun':
      return v.maintenanceRun(request)
    case 'submoduleSync':
      return v.submoduleSync(request)
    case 'mergeBaseIndependent':
      return v.mergeBaseIndependent(request.revs)
    case 'mergeBaseOctopus':
      return v.mergeBaseOctopus(request.revs)
    case 'rmCached':
      return v.rmCached(request.paths, request)
    case 'remotesWithUrls':
      return v.remotesWithUrls()
    case 'raw': {
      const verb: GitVerb<CommandResult> = {
        argv: request.argv,
        // Unchecked `raw` skips `gate` (see `execute`), so this only matters
        // for `rawChecked`, where no exit code is an absence.
        absent: [],
        parse: (r) => r,
      }
      if (request.input !== undefined) verb.input = request.input
      return verb
    }
  }
}

/**
 * The default backend: every request becomes a `git` subprocess, run through
 * an {@link AsyncCommandRunner} so the caller decides how spawning happens
 * (and tests inject a fake). The default runner spawns the `git` found on an
 * absolute `PATH` entry, so a `git` file in the checkout cannot run in its
 * place.
 *
 * `rawBytes` runs on a second runner, `bytesRunner`, which keeps stdout as
 * bytes. Without `runner` it defaults to `spawnRunnerBytesAsync` with the same
 * `PATH` rule. A backend given a `runner` and no `bytesRunner` rejects
 * `rawBytes` with {@link UnsupportedRequest}, so a fake or a supervised runner
 * is never bypassed by a default spawn.
 */
export function cliBackend(
  opts: {
    runner?: AsyncCommandRunner | undefined
    /**
     * The runner for `rawBytes`. See the function doc for its default.
     *
     * @experimental command-seam's bytes runners are experimental.
     */
    bytesRunner?: AsyncBytesCommandRunner | undefined
    /**
     * The repository to work on, added to every call as `--git-dir` /
     * `--work-tree`. They are set on the backend, not on `GitRequest`, because
     * they are CLI flags. A backend built on a pure-JavaScript git has no
     * `--git-dir` to receive.
     */
    gitDir?: string | undefined
    workTree?: string | undefined
    /**
     * Entries merged over the parent environment on every call this backend
     * makes, under any per-call `env`. Use it to set an identity or a
     * `GIT_SSH_COMMAND` once, instead of passing it on every call. An
     * `undefined` value removes the variable from git's environment.
     */
    env?: GitEnv | undefined
    /**
     * `-c <key>=<value>` settings added to every call, before the call's own
     * `config`. A bad key throws a `TypeError` here.
     */
    config?: readonly GitConfigEntry[] | undefined
    /** The default time limit for every call; a call's `timeoutMs` replaces it. */
    timeoutMs?: number | undefined
    /** The default `processGroup` for every call; a call's own value replaces it. */
    processGroup?: boolean | undefined
    /** The default `killTree` for every call; a call's own value replaces it. */
    killTree?: boolean | undefined
    /**
     * Pins the git version: `'2.55.0'`, or a whole `git version …` line.
     * Version-gated requests then use it and never run `git --version`, and
     * the `version` request returns it. Set it with a fake runner. An
     * unparsable value throws a `RangeError` here.
     */
    gitVersion?: string | undefined
  } = {},
): GitBackend {
  const runner = opts.runner ?? spawnRunnerAsync('git', { absolutePathOnly: true })
  const bytesRunner = bytesRunnerFor(opts, () =>
    spawnRunnerBytesAsync('git', { absolutePathOnly: true }),
  )
  const pinned = pinnedGitVersion(opts.gitVersion)
  // A failed probe names `report`: the gated verb's argv, so a missing git
  // reads `git worktree: …` rather than `git --version: …`.
  const versionOf = (run: AsyncCommandRunOptions, report: string[]): Promise<GitVersion> =>
    pinned === undefined
      ? probeGitVersionAsync(runner, {
          env: run.env,
          timeoutMs: run.timeoutMs,
          signal: run.signal,
          report,
        })
      : Promise.resolve(pinned)
  const repo = repoPrefix(opts.gitDir, opts.workTree)
  // Checked here, so a bad key fails where the backend is built.
  const baseConfig = configPrefix(opts.config)
  /** What every argv starts with: the binding, then the backend's and the call's `-c` settings. */
  const prefixFor = (callOpts: GitCallOptions): string[] => [
    ...repo,
    ...baseConfig,
    ...configPrefix(callOpts.config),
  ]
  return {
    argvFor(argv: string[], callOpts: GitCallOptions = {}): string[] {
      return [...prefixFor(callOpts), ...argv]
    },
    // The same runners, so the version cache is shared.
    withoutRepository(): GitBackend {
      return cliBackend({
        ...opts,
        runner,
        bytesRunner,
        gitDir: undefined,
        workTree: undefined,
        env: withoutRepositoryEnv(opts.env),
      })
    },
    async execute<R extends GitRequest>(
      cwd: string,
      request: R,
      callOpts: GitCallOptions = {},
    ): Promise<GitResults[R['kind']]> {
      const runOpts: AsyncCommandRunOptions = { cwd }
      const timeoutMs = callOpts.timeoutMs ?? opts.timeoutMs
      if (timeoutMs !== undefined) runOpts.timeoutMs = timeoutMs
      if (callOpts.signal !== undefined) runOpts.signal = callOpts.signal
      const processGroup = callOpts.processGroup ?? opts.processGroup
      if (processGroup !== undefined) runOpts.processGroup = processGroup
      const killTree = callOpts.killTree ?? opts.killTree
      if (killTree !== undefined) runOpts.killTree = killTree
      const prefix = prefixFor(callOpts)
      if (callOpts.maxOutputBytes !== undefined) runOpts.maxOutputBytes = callOpts.maxOutputBytes
      // Per-call entries win over the backend's, matching `Git`.
      const env = mergeEnv(opts.env, callOpts.env)
      if (env !== undefined) runOpts.env = env
      const req: GitRequest = request
      // `version` is answered from the per-runner cache, like the probe a
      // version-gated verb makes.
      if (req.kind === 'version') {
        return (await versionOf(runOpts, ['--version'])) as GitResults[R['kind']]
      }
      if (req.kind === 'rawBytes') {
        if (bytesRunner === undefined) {
          throw new UnsupportedRequest(req.kind, 'cliBackend with a runner and no bytesRunner')
        }
        if (req.input !== undefined) runOpts.input = req.input
        const argv = prefix.length === 0 ? req.argv : [...prefix, ...req.argv]
        const result = await bytesRunner.run(argv, runOpts)
        return (req.checked === true ? gateBytes(result, argv) : result) as GitResults[R['kind']]
      }
      const gated = toVerb(req)
      // A verb that needs a git feature runs in the form this git supports,
      // or rejects as `unsupported-git`. Others never probe.
      const verb =
        gated.needs === undefined
          ? gated
          : versionedVerb(gated, await versionOf(runOpts, [...prefix, ...gated.argv]), prefix)
      if (verb.input !== undefined) runOpts.input = verb.input
      // The verb's own entries (the C locale) win over the backend's and the call's.
      if (verb.env !== undefined) runOpts.env = { ...runOpts.env, ...verb.env }
      const argv = prefix.length === 0 ? verb.argv : [...prefix, ...verb.argv]
      const result = await runner.run(argv, runOpts)
      // Unchecked `raw`, and unchecked `rawBytes` above, are the only requests
      // that skip `gate`: they return the result at any exit code. Everything
      // else goes through the same `gate` the sync client uses.
      const checked = req.kind !== 'raw' || req.checked === true
      // The prefixed argv is what ran, so it is what a `CommandFailed` reports.
      const value = checked ? gate(verb, result, argv) : verb.parse(result, argv)
      // `GitResults` restates the verb table's return types for callers. The
      // two are kept in step by hand, and this cast is where they meet.
      return value as GitResults[R['kind']]
    },
  }
}

/**
 * Wrap a partial implementation: any request kind the object does not handle
 * rejects with {@link UnsupportedRequest} instead of failing as `undefined`.
 * Use it for a backend that covers only some operations.
 *
 * @experimental Part of the backend interface; see {@link GitBackend}.
 */
export function partialBackend(
  name: string,
  impl: Partial<{
    [K in GitRequestKind]: (
      cwd: string,
      request: Extract<GitRequest, { kind: K }>,
      opts: GitCallOptions,
    ) => Promise<GitResults[K]>
  }>,
): GitBackend {
  return {
    execute<R extends GitRequest>(
      cwd: string,
      request: R,
      opts: GitCallOptions = {},
    ): Promise<GitResults[R['kind']]> {
      const handler = impl[request.kind]
      if (handler === undefined) {
        return Promise.reject(new UnsupportedRequest(request.kind, name))
      }
      // The lookup narrows `impl` to the union of every handler signature;
      // the key that selected it is the same key that types the result, which
      // the indexed access cannot express. Sound by construction.
      const run = handler as unknown as (
        c: string,
        r: R,
        o: GitCallOptions,
      ) => Promise<GitResults[R['kind']]>
      return run(cwd, request, opts)
    },
  }
}
