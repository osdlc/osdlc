/**
 * The inventory a sweep produces, and the vocabulary it is described in.
 *
 * A sweep returns rows. Each row is one thing that could be deleted — a
 * worktree, a local branch, a remote branch — with the sweep's verdict on it,
 * the action that would delete it, the risks that action carries, and the
 * evidence behind it all. A host that knows more than git does rewrites rows
 * through the `annotate` hook rather than reaching into classification.
 */

import type { LandingCheck } from './landing.ts'
import type { Plan } from './plan.ts'
import type { ProcessHolder } from './processes.ts'
import type { ProviderStatus } from './providers/types.ts'
import { addressOf } from './repository.ts'

/** The kinds of row, in the order a run acts on them. */
export const KINDS = ['worktree', 'branch', 'remote'] as const

/** A worktree, a local branch, or a branch on a remote. */
export type Kind = (typeof KINDS)[number]

/**
 * A row's name with its kind in front: `worktree:<path>`, `branch:<name>`,
 * `remote:<remote>/<name>`. Unique within a repository.
 */
export type RowId = `${Kind}:${string}`

/** The row id of `name` in `kind`. */
export function rowId(kind: Kind, name: string): RowId {
  return `${kind}:${name}`
}

/**
 * `<kind>:<name>` split, or null when `text` has no kind in front. A
 * one-letter prefix is a Windows drive (`C:\\…`), not a kind.
 */
export function parseRowId(text: string): { kind: Kind; name: string } | null {
  const colon = text.indexOf(':')
  if (colon <= 1) return null
  const kind = text.slice(0, colon)
  if (!(KINDS as readonly string[]).includes(kind)) return null
  return { kind: kind as Kind, name: text.slice(colon + 1) }
}

/**
 * What the sweep concluded about a row.
 *
 *   `delete`   its work is on the default branch, or it is otherwise safe to lose
 *   `review`   the signals are mixed, or it holds work; deleted only when picked
 *   `keep`     structural (the default branch, the current checkout), or in use
 *              (an open pull request); a kept row with an action is deleted only
 *              when picked
 *   `blocked`  something rules removal out; never deleted, whatever is granted
 */
export const VERDICTS = ['delete', 'review', 'keep', 'blocked'] as const

export type Verdict = (typeof VERDICTS)[number]

/**
 * What deleting a row does: `remove` a worktree, `prune` the stale record of
 * a worktree whose directory is gone, `delete` a branch. Null on a row that
 * can never be deleted.
 */
export const ACTIONS = ['remove', 'prune', 'delete'] as const

export type Action = (typeof ACTIONS)[number]

/**
 * A risk an action carries, which a person approves by name:
 *   `abandon-unmerged`  drops commits not on the default branch, or a worktree's
 *                       (or its submodules') commits and stashes no remote has
 *   `discard-changes`   drops modified, staged or untracked files in a worktree
 *                       or any of its submodules
 *   `discard-archived`  with `archive`, takes the place of both on a row whose
 *                       work the archive holds: the work leaves the machine
 *                       for an archive branch on the remote, and is deleted
 *                       here. A file the archive leaves out, and a submodule's
 *                       work, keep their own risk
 *   `confirm-open-pr`   the branch has an open pull request, or open pull
 *                       requests could not be checked (the CLI is missing or
 *                       signed out, or the listing failed) so one cannot be
 *                       ruled out; deleting the remote branch closes it
 */
export const RISKS = [
  'abandon-unmerged',
  'discard-changes',
  'discard-archived',
  'confirm-open-pr',
] as const

export type Risk = (typeof RISKS)[number]

/** The risks whose flag is set, in canonical order. */
export function risksFor(flags: Partial<Record<Risk, boolean>>): Risk[] {
  return RISKS.filter((name) => flags[name] === true)
}

/** A condition that rules out removing a worktree, whatever is granted. */
export type Blocker =
  | 'locked-worktree'
  | 'live-process'
  | 'process-probe-failed'
  | 'hidden-index-flags'
  | 'nested-repository'
  | 'branch-in-other-worktree'
  | 'submodule-unreadable'
  | 'worktree-unreadable'

/** Why a merged PR does not prove that a tip landed. */
export type PrEvidenceGap = 'other-repo' | 'other-base' | 'head-moved'

/** A pull request, reduced to what classification consults. */
export interface PRInfo {
  number: number
  state: string
  mergedAt: string | null
  headRef: string
  /** The PR's head commit; null when the provider did not report one. */
  headOid: string | null
  /** The branch the PR targets. */
  baseRef: string
  title: string
  url: string
  /** The login of the account that opened it; null or absent when the provider did not say. */
  author?: string | null
  /**
   * The repository the PR targets, so the one it was merged in:
   * `<host>/<project>`. A fork's listing holds its parent's PRs too. Null or
   * absent when the provider could not name it.
   */
  repository?: string | null
}

/**
 * How a row's PR was found: by the row's branch name, by its upstream's name
 * (a branch pushed under another name), or by its tip commit.
 */
export type PrFoundBy = 'name' | 'upstream' | 'commit'

/**
 * A row's pull request, as evidence: the PR without its head branch, which is
 * the row's own name or upstream, or is in the row's note when found by commit.
 */
export type PrEvidence = Omit<PRInfo, 'headRef'> & {
  /** For a merged PR: `exact-head` when it proves the tip landed, otherwise the gap. */
  proof?: 'exact-head' | PrEvidenceGap
  foundBy?: PrFoundBy
}

/** Evidence every kind of row records about whether its work landed. */
export interface LandingEvidence {
  /** The default branch the row was judged against, as a ref: `origin/main`, or `main` without a remote. */
  landedAgainst?: string
  pr?: PrEvidence
  /** The work is on the default branch: by ancestry, an exact-head merged PR, or a patch match. Absent on a row not judged. */
  merged?: boolean
  /**
   * Commits not on the default branch; null when they could not be counted.
   * On a branch row, counted against `landedAgainst`, or against
   * `uniqueCommitsAgainst` when that is set. On a worktree row, the commits
   * ahead of `compareAgainst`, which is the branch's upstream when it has one.
   */
  uniqueCommits?: number | null
  /** Set when the work landed under other commit ids. */
  landing?: 'patch-equivalent'
  /** Which patch check passed. */
  landingCheck?: LandingCheck
  /** True when `git merge-tree` agreed the content is on the default branch. */
  landingContentConfirmed?: boolean
  /** Commits of a partly landed branch that have no patch-equivalent commit. */
  unmatchedCommits?: string[]
  /** The weaker check by commit subject, author and author date, run only when no patch check passed. */
  subjectsLanded?: SubjectsLanded
}

/** How many of a branch's commits have a commit with the same subject, author and author date on the default branch. */
export interface SubjectsLanded {
  /** Commits whose subject, author and author date match a commit on the default branch since the merge base. */
  matched: number
  /** Commits on the branch that are not on the default branch. */
  total: number
  /** The commits that did not match, as `<short sha> <subject>`; capped, so `total - matched` is the full count. */
  unmatched: string[]
  /**
   * Set when every commit of a local branch or a worktree matched: true when
   * the change to each file is on the default branch too, so the match is not
   * by subject alone. False also when a file could not be compared. Never set
   * on a remote branch, whose verdict does not use it.
   */
  changesPresent?: boolean
}

/** How a branch shows it was worked on, for a worktree merged by ancestry alone. */
export type BranchUse = 'commits' | 'upstream'

/** One submodule of a worktree, as evidence. */
export interface SubmoduleEvidence {
  path: string
  populated: boolean
  head: string | null
  recorded: string | null
  dirtyFiles: number
  /**
   * Commits that a ref or HEAD in its git dir holds, and no remote-tracking ref.
   * One that only tags hold is not counted when the sweep fetched and a remote
   * of the submodule has those tags.
   */
  unpushedCommits: number
  stashes: number
  /**
   * As the worktree's own `headReflog`, with an entry for HEAD of each worktree
   * linked to the submodule. Null when it has no git dir, or could not be read.
   */
  headReflog?: string[] | null
  /** Set when a remote has the tags that alone hold unpushed commits: a digest of the tags. */
  fetchedTags?: string
  error?: string
}

export interface WorktreeEvidence extends LandingEvidence {
  path: string
  branch: string | null
  head: string | null
  bare: boolean
  detached: boolean
  primary: boolean
  /**
   * Bytes the directory takes on disk, read only with the `sizes` option; null
   * when `du` could not say. Absent for a directory that is gone. Not part of
   * a plan's fingerprint: growth after planning does not drop the row.
   */
  sizeBytes?: number | null
  /** The directory is there and is still a checkout. */
  onDisk?: boolean
  /** The directory is there but is no longer a checkout (its `.git` is gone). */
  directoryLeft?: boolean
  /** Absent when `readError` is set: what the worktree holds is then not known. */
  dirtyFiles?: number
  /**
   * Why the worktree could not be read, one broken submodule being enough. The
   * row is then `blocked`. Absent when it could be.
   */
  readError?: string
  /** Absent when `readError` is set. */
  unpushedCommits?: number
  /** What `unpushedCommits` was counted against: the upstream, or the default branch. */
  compareAgainst?: string
  /**
   * True when `compareAgainst` did not resolve (a remote never fetched), so
   * `unpushedCommits` is not known; the row then carries `abandon-unmerged`.
   */
  aheadUnknown?: boolean
  branchExists?: boolean
  /** Set for a worktree merged by ancestry alone; null when its branch looks freshly made. */
  branchUsed?: BranchUse | null
  lockReason?: string | null
  /** The lock's owner is dead, so the lock is cleared before the remove. */
  staleLock?: boolean
  lockOwner?: { pid: number; startedAt: string | null }
  liveProcesses?: ProcessHolder[]
  idleShells?: ProcessHolder[]
  processProbeError?: string
  /** Count of skip-worktree and assume-unchanged files. */
  hiddenIndexFlags?: number
  /** The first ten of them. */
  hiddenIndexPaths?: string[]
  nestedRepositories?: string[]
  otherWorktrees?: string[]
  submodules?: SubmoduleEvidence[]
  submoduleDirtyFiles?: number
  /**
   * Submodules whose directory is missing while the index records HEAD's
   * commit for them. Their status line is not counted in `dirtyFiles`.
   */
  missingSubmodules?: string[]
  /**
   * Remote-tracking branches (`origin/feature`) of the fetched remote whose history holds HEAD,
   * the default branch excluded. Set only for a clean worktree, used or detached, of a fetched sweep.
   */
  recoverableFrom?: string[]
  /**
   * For a clean detached worktree whose HEAD the default branch or a fetched
   * remote branch holds, or whose patches landed: when its HEAD last moved (ISO
   * 8601). The later of the newest time in its HEAD reflog and the time its
   * `HEAD` file was written, so a backdated commit still counts as a move.
   * Null when neither can be read. It must be `DETACHED_IDLE_DAYS` old for the
   * row to be a `delete`.
   */
  headMovedAt?: string | null
  /**
   * The git operations left unfinished in it: `rebase`, `am`, `bisect`,
   * `merge`, `cherry-pick`, `revert`, or `cherry-pick or revert`. Its git dir
   * may hold the only copy of what they put aside, so the row is never a
   * `delete` and carries `abandon-unmerged`. Absent for none.
   */
  operations?: string[]
  /**
   * For a detached worktree: the commits its HEAD moved off that no branch, tag
   * or remote-tracking branch holds, so only its HEAD reflog, which goes with
   * it, does. Null when that could not be told. Absent for none. Either way
   * the row is never a `delete` and carries `abandon-unmerged`.
   */
  reflogOnlyCommits?: string[] | null
  /**
   * The newest entry in its HEAD reflog, for a worktree on disk: another one
   * later says that HEAD has moved since. Empty when there is none (they expired,
   * or git keeps none here), null when the reflog could not be read.
   */
  headReflog?: string[] | null
  /** Its submodules make plain `git worktree remove` refuse, so the remove is forced. */
  forcedForSubmodules?: boolean
  /**
   * Set for a gone worktree whose branch does not hold its HEAD (detached, or
   * the branch was deleted): whether a local branch, tag or remote-tracking
   * branch does. Null when git could not say. Not true: the prune would leave
   * the commit unreachable, so it needs `abandon-unmerged`.
   */
  headOnRef?: boolean | null
}

export interface BranchEvidence extends LandingEvidence {
  branch: string
  upstream: string | null
  track: string | null
  lastCommit: string
  /** The time of the newest entry in the branch's own reflog (ISO 8601); absent when it has none. */
  lastUsed?: string
  sha: string
  /** Null when the remote default branch was not found. */
  ancestorOfRemoteMain?: boolean | null
  /**
   * The local default branch, when `landedAgainst` was missing and
   * `uniqueCommits` was counted against it instead. It may be behind or ahead
   * of the remote one, so the count is a guide, not exact.
   */
  uniqueCommitsAgainst?: string
  /** The worktree whose removal frees this branch; it is deleted only when that worktree goes in the same run. */
  worktree?: string
}

export interface RemoteEvidence extends LandingEvidence {
  branch: string
  remote: string
  sha: string
  /** A local branch has the same name, in the checkout that judged the row. */
  hasLocal: boolean
  ancestorOfRemoteMain?: boolean
}

interface RowCommon {
  id: RowId
  /** The row's name within its kind: a worktree's path, a branch name, `<remote>/<branch>`. */
  name: string
  verdict: Verdict
  /** What deleting it does; null when it can never be deleted. */
  action: Action | null
  /** One line, already phrased for a report. */
  why: string
  /** What its action would lose, which a person must allow by name. */
  risks: Risk[]
  /** Non-empty exactly when `verdict` is `blocked`. */
  blockers: Blocker[]
  /** The literal commands that would carry out `action`. Never run by the sweep. */
  commands: string[]
  /**
   * Sentences on what is unclear or what to do about a blocker. A list, so a
   * host appends its own before anything is rendered.
   */
  notes: string[]
}

export interface WorktreeRow extends RowCommon {
  kind: 'worktree'
  evidence: WorktreeEvidence
}

export interface BranchRow extends RowCommon {
  kind: 'branch'
  evidence: BranchEvidence
}

export interface RemoteRow extends RowCommon {
  kind: 'remote'
  evidence: RemoteEvidence
}

/** One thing that could be deleted, and the sweep's verdict on it. */
export type Row = WorktreeRow | BranchRow | RemoteRow

/** A row whose deletion only prunes a stale worktree record. */
export function isPrune(row: Pick<Row, 'verdict' | 'action'>): boolean {
  return row.verdict === 'delete' && row.action === 'prune'
}

type Defaulted = 'commands' | 'notes' | 'risks' | 'blockers'

/** The fields a classifier supplies for a row of type `R`; kind, name and evidence it fixes once. */
export type RowFields<R extends Row> = Omit<R, Defaulted | 'id' | 'kind' | 'name' | 'evidence'> &
  Partial<Pick<R, Defaulted>>

/** Build a row, defaulting its lists to empty. */
export function makeRow<R extends Row>(
  partial: Omit<R, Defaulted | 'id'> & Partial<Pick<R, Defaulted>>,
): R {
  return {
    ...partial,
    id: rowId(partial.kind, partial.name),
    commands: partial.commands ?? [],
    notes: partial.notes ?? [],
    risks: partial.risks ?? [],
    blockers: partial.blockers ?? [],
  } as R
}

/**
 * One remote a sweep touches, as it resolved it: the default remote, each
 * remote whose branches it judges, and the `against` remote.
 */
export interface RemoteInfo {
  name: string
  /** The sweep judges this remote's branches. */
  judged: boolean
  /**
   * Its own default branch, which is kept: what `refs/remotes/<name>/HEAD`
   * points at, else `main`, then `master`, where the remote has them.
   */
  defaultBranch: string
  /** As {@link RepoInfo.slug}, for this remote. */
  slug: string | null
  /**
   * The repository its URL names on a forge, `<host>/<project>` with every
   * group, as {@link PRInfo.repository} has it; null or absent when the URL
   * names none. An SSH alias is the host it stands for when a sweep looked
   * pull requests up and the remotes differ in host.
   */
  repository?: string | null
  /**
   * The repository its URL names, for matching remotes: `host[:port]` and the
   * full path, lower-cased on a GitHub or GitLab host. `slug` is for reading,
   * and leaves out the port and all but the last groups. Null when the URL
   * names no repository on a network host.
   */
  address?: string | null | undefined
  /**
   * The repository's name as its provider gives it now, in the form of
   * `slug`: after a rename, the new name. Null or absent when no signed-in
   * provider was asked, or it could not say. A sweep keys duplicate checkouts
   * and remote rows by it, else by `address`.
   */
  canonical?: string | null | undefined
  /** As {@link RepoInfo.provider}, for this remote; null for a remote not judged. */
  provider: ProviderStatus | null
}

/** A host no provider was asked about, and the CLI that would have been. */
export interface NotAsked {
  tool: string
  host: string
}

/** What the sweep learned about a repository before inventorying it. */
export interface RepoInfo {
  /** The main checkout's root, even when the sweep was pointed at a worktree. */
  root: string
  /**
   * `owner/name` for a github.com remote, `host/owner/name` for one on another
   * host, or null when the remote names no repository.
   */
  slug: string | null
  /** The local default branch: the default remote's default branch, or `main`, then `master`, without one. */
  mainBranch: string
  /**
   * The default remote: `origin`, else the remote the local default branch
   * tracks, else the only remote. Null when none of those exists. Local rows
   * are judged against its default branch.
   */
  remote: string | null
  currentBranch: string
  /**
   * The default remote's provider, asked for the local rows' pull requests,
   * and what its probe found. Null when none was asked: `provider: 'none'`;
   * or, under `auto`, no default remote, one whose URL names no host, or, in a
   * sweep with no remote rows, a host other than github.com and gitlab.com
   * that the provider's CLI is not signed in to. An explicit `github` or
   * `gitlab` is asked even with no default remote.
   */
  provider: ProviderStatus | null
  /**
   * Set when `provider` is null because the CLI `auto` would ask about the
   * default remote's host is not signed in to it (or is missing), so the host
   * may be a forge of that kind or no forge at all.
   */
  notAsked?: NotAsked
  /** Every remote the sweep fetched before classifying, the `against` remote included. */
  fetchedRemotes: string[]
  /** Every remote the repository has, touched or not. */
  allRemotes: string[]
  /**
   * Every remote the sweep touches, each with its own default branch: the
   * default remote, the remotes whose branches it judges (`judged`, in the
   * order asked), and the `against` remote.
   */
  remotes: RemoteInfo[]
  /** The remote whose default branch every row is judged against instead of its own; null without one. */
  against: string | null
}

/** The remotes whose branches the sweep judges, in the order asked. */
export function judgedRemotes(repo: RepoInfo): RemoteInfo[] {
  return repo.remotes.filter((r) => r.judged)
}

/** A default branch a row's work can land on, and the remote it is on; null for the local default branch. */
export interface LandedAgainst {
  remote: string | null
  branch: string
}

/** `<remote>/<branch>`, or the bare branch without a remote: for a person to read. Git given it may find a local branch or a tag of that name first. */
export function refOf(against: LandedAgainst): string {
  return against.remote === null ? against.branch : `${against.remote}/${against.branch}`
}

/**
 * {@link refOf} as a whole ref name, for a git call. `origin/main` alone is
 * also a local branch or a tag of that name, which git reads first.
 */
export function fullRefOf(against: LandedAgainst): string {
  return `refs/${against.remote === null ? 'heads' : 'remotes'}/${refOf(against)}`
}

/**
 * What rows of `remote` are judged against; no `remote` for local rows
 * (worktrees and local branches). With `against`, every row is judged against
 * that. Otherwise a remote's branches are judged against its own default
 * branch, and local rows against the default remote's.
 */
export function landedFor(repo: RepoInfo, remote?: RemoteInfo): LandedAgainst {
  if (repo.against !== null) {
    const against = repo.remotes.find((r) => r.name === repo.against)
    return { remote: repo.against, branch: against?.defaultBranch ?? repo.mainBranch }
  }
  if (remote === undefined) return { remote: repo.remote, branch: repo.mainBranch }
  return { remote: remote.name, branch: remote.defaultBranch }
}

/** True when the repository has a default remote the sweep did not fetch, so its refs may be stale. */
export function isUnfetched(repo: RepoInfo): boolean {
  return repo.remote !== null && !repo.fetchedRemotes.includes(repo.remote)
}

/** Rows of one kind, counted by what the sweep concluded. */
export interface Bucket {
  total: number
  /** Rows whose work is on the default branch. Rows kept for structure are not judged. */
  merged: number
  /** `delete` rows that delete something. */
  delete: number
  /** `delete` rows that only prune a stale worktree record. */
  prune: number
  review: number
  blocked: number
  keep: number
}

export type Counts = Record<Kind, Bucket>

export function emptyBucket(): Bucket {
  return { total: 0, merged: 0, delete: 0, prune: 0, review: 0, blocked: 0, keep: 0 }
}

/** Per-kind counts over `rows`, every kind present. */
export function countRows(rows: readonly Row[]): Counts {
  const out = Object.fromEntries(KINDS.map((k) => [k, emptyBucket()])) as Counts
  for (const row of rows) {
    const bucket = out[row.kind]
    bucket.total += 1
    if (row.evidence.merged === true) bucket.merged += 1
    if (isPrune(row)) bucket.prune += 1
    else bucket[row.verdict] += 1
  }
  return out
}

/** `counts` summed across kinds. */
export function totalOf(counts: Counts): Bucket {
  const out = emptyBucket()
  for (const kind of KINDS) {
    for (const key of Object.keys(out) as (keyof Bucket)[]) out[key] += counts[kind][key]
  }
  return out
}

/** Bytes the `delete` rows and the `review` rows take on disk; see {@link reclaimableOf}. */
export interface Reclaimable {
  delete: number
  review: number
  /** How many `delete` or `review` worktrees have no size read, so the totals are lower bounds. */
  unsized: number
}

/** The bytes `rows` would free, per verdict. Rows with no size read count for nothing. */
export function reclaimableOf(rows: readonly Row[]): Reclaimable {
  const out: Reclaimable = { delete: 0, review: 0, unsized: 0 }
  for (const row of rows) {
    if (row.kind !== 'worktree') continue
    if (row.verdict !== 'delete' && row.verdict !== 'review') continue
    if (typeof row.evidence.sizeBytes === 'number') out[row.verdict] += row.evidence.sizeBytes
    else if (row.evidence.sizeBytes === null) out.unsized += 1
  }
  return out
}

/** One repository's rows, or the reason there are none. */
export interface RepoSweep {
  /** The path the sweep was pointed at, whether or not it could be read. */
  path: string
  /** Present when the repository could be read. */
  repo: RepoInfo | null
  rows: Row[]
  counts: Counts
  /** Bytes freed by the `delete` rows and by the `review` rows; null when `sizes` was off. */
  reclaimableBytes: Reclaimable | null
  /**
   * What the sweep could not look up for this repository and judged without,
   * one sentence each: a remote branch listing or a pull request listing that
   * failed, a pull request lookup the provider's CLI could not make (missing
   * or signed out), or, offline, a remote with no tracking refs on disk. The
   * rows stand on the evidence that was left.
   * Empty when nothing was missing.
   */
  notes: string[]
  /**
   * With `mine` or `authors`: how many remote branches were left out as
   * someone else's. Absent without either.
   */
  othersLeftOut?: number
  /** Why this repository produced no rows. Null on success. */
  error: string | null
}

/** One of a repository's `notes`, with the repository's root. */
export interface RepoNote {
  repo: string
  note: string
}

/** Every repository's `notes` in `sweep`, each with its repository. */
export function sweepNotes(sweep: Pick<Sweep, 'repos'>): RepoNote[] {
  return sweep.repos.flatMap((r) => r.notes.map((note) => ({ repo: r.repo?.root ?? r.path, note })))
}

/** A target that named no repository. */
export interface UnresolvedEntry {
  entry: string
  reason: string
}

/**
 * What resolving the targets cost. A target that is itself a checkout costs
 * nothing to find; a directory is walked, and a person who points one at the
 * wrong place deserves to be told how much was read.
 */
export interface ScanStats {
  /** Targets that had to be searched, rather than naming a checkout outright. */
  containers: number
  /** Directories read across those searches. */
  directoriesScanned: number
  /** Directories left unopened because the depth cap stopped the walk. */
  depthLimited: number
  /** Checkouts found by those searches, worktrees included, before de-duplication. */
  checkoutsFound: number
}

/** One repository checked out as two or more separate main checkouts. */
export interface DuplicateCheckout {
  /** The repository: its name as the provider gives it, else the slug its checkouts' remotes name. */
  slug: string
  /** Main-checkout paths, sorted. */
  roots: string[]
  /**
   * The other names the checkouts' remotes use for it, sorted: the names it
   * had before a rename. Absent when every remote names it as `slug` does,
   * ignoring case and the host, which an SSH alias spells differently.
   */
  renamedFrom?: string[]
}

/** The options a sweep ran with, as a plan records them so a re-check runs the same sweep. */
export type SweptWith = Plan['options']

/** Every repository swept in one run, plus the targets that named none. */
export interface Sweep {
  repos: RepoSweep[]
  unresolved: UnresolvedEntry[]
  scan: ScanStats
  duplicates: DuplicateCheckout[]
  /** Every repository's counts, summed per kind. */
  counts: Counts
  /** Every repository's `reclaimableBytes`, summed; null when `sizes` was off. */
  reclaimableBytes: Reclaimable | null
  /** Every repository's `othersLeftOut`, summed. Absent without `mine` or `authors`. */
  othersLeftOut?: number
  /** What was swept, for a plan. */
  options: SweptWith
}

/**
 * Repositories shared by two or more of `repos`, roots sorted, keyed by the
 * default remote's {@link addressOf}. The entry is named by the canonical
 * name, else the first slug; a slug whose `owner/name` differs from it in more
 * than case is a name from before a rename. A null entry or a repository whose
 * default remote has no key is left out.
 */
export function findDuplicateCheckouts(repos: readonly (RepoInfo | null)[]): DuplicateCheckout[] {
  const byKey = new Map<string, { name: string; roots: Set<string>; slugs: Set<string> }>()
  for (const repo of repos) {
    const remote = repo?.remotes.find((r) => r.name === repo.remote)
    if (repo === null || remote === undefined) continue
    const name = remote.canonical ?? remote.slug
    const key = addressOf(remote)
    if (name === null || key === null) continue
    const found = byKey.get(key) ?? { name, roots: new Set<string>(), slugs: new Set<string>() }
    // A canonical name names the entry over a slug seen first.
    if (remote.canonical != null) found.name = remote.canonical
    found.roots.add(repo.root)
    if (remote.slug !== null) found.slugs.add(remote.slug)
    byKey.set(key, found)
  }
  return [...byKey.values()]
    .filter(({ roots }) => roots.size > 1)
    .map(({ name, roots, slugs }) => {
      const renamedFrom = [...slugs].filter((s) => ownerAndName(s) !== ownerAndName(name))
      return {
        slug: name,
        roots: [...roots].sort(),
        ...(renamedFrom.length === 0 ? {} : { renamedFrom: renamedFrom.sort() }),
      }
    })
    .sort((a, b) => a.slug.localeCompare(b.slug))
}

export function emptyScan(): ScanStats {
  return { containers: 0, directoriesScanned: 0, depthLimited: 0, checkoutsFound: 0 }
}

/**
 * What a sweep is doing, for a status line. `repo` is the path being swept;
 * `index` and `of` place it among the run's repositories. `done` and `total`
 * count rows within a step that walks many.
 */
export interface SweepProgress {
  repo: string
  index: number
  of: number
  step: 'discover' | 'fetch' | 'prs' | 'size' | Kind
  done?: number
  total?: number
  /** The CLI asked during the `prs` step: `gh`, `glab`. */
  tool?: string
}

/**
 * Why the library refused. Nothing has been touched when it throws.
 *
 *   `conflict`        options that contradict each other, or one that would have no effect
 *   `bad-input`       a malformed row id or an unknown risk
 *   `not-found`       a picked, spared or allowed row the plan does not have
 *   `ambiguous`       a row id that matches rows in more than one repository
 *   `spared-changed`  a spared remote branch is gone or moved since the plan
 *   `bad-plan`        a plan that cannot be read, or one from another plan version
 */
export type ErrorCode =
  'conflict' | 'bad-input' | 'not-found' | 'ambiguous' | 'spared-changed' | 'bad-plan'

export class RepoCleanerError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'RepoCleanerError'
    this.code = code
  }
}

/** A slug's or a canonical name's last two segments, lower-cased: the name without its host. */
function ownerAndName(slug: string): string {
  return slug.toLowerCase().split('/').slice(-2).join('/')
}
