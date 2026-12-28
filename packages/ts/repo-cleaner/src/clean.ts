/**
 * Cleaning up: `check` a plan against an approval, then `run` what it shows.
 *
 * `check` resolves the approval (the rows selected or picked, the rows
 * spared, the risks allowed), refuses one that contradicts itself, sweeps every plan repository
 * again and drops each selected row that is gone, cannot be deleted, moved
 * since the plan, or carries a risk not allowed. It returns the steps a run
 * would take. `run` sweeps once more and takes those steps in a fixed order,
 * skipping only the steps that depend on a failed one (a failed tip check of a
 * spared remote branch stops the run):
 *
 * 1. spared remote branches, each tip checked with `ls-remote`;
 * 2. with `archive`, one archive per repository, pushed to its remote and
 *    checked with `ls-remote` before anything is deleted (see `archive.ts`);
 * 3. worktrees, each unlocked first when its lock's owner is dead, and each
 *    checked again for live processes just before it is unlocked or removed,
 *    and for nested repositories, hidden edits and submodule work just before
 *    it is removed; one with submodules is removed with `--force`, after its
 *    files are checked again too; none goes while a git operation begun since
 *    is unfinished in it, nor a detached one whose HEAD moved;
 * 4. local branches;
 * 5. remote branches.
 *
 * A worktree whose directory is gone goes by its own record. One left without
 * its `.git` takes the repository-wide prune, last, and only while that prune
 * would drop nothing the run does not select.
 *
 * Branch deletes are compare-and-swap on the planned sha. Every step is
 * verified, and the receipt is rewritten after each.
 */

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'

import { failureOf } from '@osdlc/cli-tool'
import { shellJoin } from '@osdlc/command-seam'
import { nodeGuard } from '@osdlc/path-guard/node'
import {
  PUSH_REJECTIONS,
  sshAliasResolver,
  type Git,
  type GitFailure,
  type PrunedWorktree,
  type SshAliasResolver,
} from '@osdlc/typed-git'

import {
  coverageOf,
  mayContribute,
  stampHolds,
  worktreeStamp,
  pushArchive,
  type ArchiveOptions,
  type ArchiveRowJob,
} from './archive.ts'
import {
  allowed,
  keyOf,
  resolveApproval,
  same,
  uniq,
  type Approval,
  type PickedByAge,
  type Resolved,
  type ResolvedApproval,
} from './approval.ts'
import { localDeleteCommand, remoteDeleteCommand } from './branches.ts'
import { probedOnce } from './discover.ts'
import { gitClient } from './git-client.ts'
import { branchesBusy, operationsIn } from './in-progress.ts'
import type { Annotate } from './hooks.ts'
import type { CleanCandidate } from './candidates.ts'
import { fingerprint, movedSince, runnable, type Plan, type PlanRepo } from './plan.ts'
import { localPrDoubt, notAskedWhy, prsUnchecked } from './prs.ts'
import {
  busyHolders,
  defaultProcessProbe,
  describeHolder,
  isOwnPruneHold,
  parseLockOwner,
  pruneHoldReason,
  type ProcessProbe,
} from './processes.ts'
import {
  RECEIPT_VERSION,
  type ArchiveRecord,
  type Dropped,
  type Receipt,
  type Step,
} from './receipt.ts'
import { ghClient, providers, type PrProvider, type ProviderName } from './providers/index.ts'
import { defaultCacheDir, mirrorProblem } from './remote-mirror.ts'
import {
  canonicalAddress,
  mayBeSameRepository,
  mayDeleteFrom,
  nameFromCanonical,
  nameFromUrl,
  networkRemoteKey,
  repositoryAddress,
  type RepositoryName,
} from './repository.ts'
import { sizeOf } from './size.ts'
import {
  headsMoved,
  inspectSubmodules,
  readIndexHazards,
  submoduleHazards,
  type SubmoduleReport,
} from './submodules.ts'
import { holdFreedBranches, sweepRepo, type Runners } from './sweep.ts'
import {
  KINDS,
  RepoCleanerError,
  type Kind,
  judgedRemotes,
  landedFor,
  refOf,
  type RemoteRow,
  type RepoInfo,
  type Risk,
  type Row,
  type RowId,
  type Sweep,
  type SweepProgress,
  type WorktreeEvidence,
  makeRow,
  parseRowId,
  sweepNotes,
  type RepoNote,
} from './types.ts'
import { errorText, mayExist, readErrorText } from './util.ts'
import {
  operationsPhrase,
  readHeadReflog,
  reflogOnlyCommits,
  remoteOf,
  removeIsForced,
  worktreeCommands,
} from './worktrees.ts'
import { writeJsonAtomic } from './write-json.ts'

interface Shared extends Runners {
  /**
   * Where the caller stands: the base for relative worktree paths, and, but for
   * a plan of one `branch`, a worktree never removed. Defaults to the process's cwd.
   */
  cwd?: string | undefined
  /** A host's re-ranking, applied to every re-sweep as the sweep applied it. */
  annotate?: Annotate | undefined
  /** Told what the re-sweep is doing, for a status line. */
  onProgress?: ((progress: SweepProgress) => void) | undefined
  /** How long one repository's fetch in the re-sweep may take, in ms; as `SweepOptions.fetchTimeoutMs`. */
  fetchTimeoutMs?: number | undefined
  /**
   * Archive unlanded work to the repository's remote before anything is
   * deleted, and let `discard-archived` stand for `abandon-unmerged` and
   * `discard-changes` on a row the archive holds. Pass it to `check`; `run`
   * takes it from the preview unless given again.
   */
  archive?: ArchiveOptions | undefined
}

export interface CheckOptions extends Shared {
  /**
   * A sweep made just now, used as the re-check instead of sweeping again: for
   * a preview straight after a sweep. A repository whose remote rows it read
   * from disk (offline) is swept again, asking the remote. `run` always sweeps
   * again.
   */
  sweep?: Sweep | undefined
  /** Where remote URL clones are kept; a plan repository there must still push only where it fetches from. */
  cacheDir?: string | undefined
}

export interface RunOptions extends Shared {
  /** Where the receipt is rewritten after each step; none when absent. */
  receiptPath?: string | undefined
  /** Where the plan came from, recorded in the receipt. Default `(memory)`. */
  source?: string | undefined
  now?: (() => Date) | undefined
  /** Told once the steps are known, before the first runs; each step's `result` is updated in place. */
  onStart?: ((steps: readonly Step[]) => void) | undefined
  /** Told before each step: its index, the step count and the step. */
  onStep?: ((index: number, total: number, step: Step) => void) | undefined
  /** Told after each step, with its `result` set, before the receipt is saved. */
  onStepDone?: ((index: number, total: number, step: Step) => void) | undefined
  /**
   * Told the run's own re-check's notes, before the first step: what it judged
   * without. The re-check may differ from the preview's, for example when a
   * listing fails only at the run.
   */
  onNotes?: ((notes: RepoNote[]) => void) | undefined
  /**
   * How long measuring a worktree before its removal may take, in ms, for the
   * step's `freedBytes`. Defaults to {@link sizeOf}'s cap.
   */
  sizeTimeoutMs?: number | undefined
}

/** What a run would do, for a person to approve: the steps, and the rows dropped and why. */
export interface Preview {
  plan: Plan
  approval: ResolvedApproval
  /** Each with `result: 'would-run'`. */
  steps: Step[]
  dropped: Dropped[]
  /** Allowed risks no row that runs carries. Not an error: what a row carries can change between runs. */
  unusedAllows: { risk: Risk; row: RowId | null }[]
  /**
   * `RepoSweep.notes`, with each repository's root: what the re-check judged
   * without. With a sweep passed in (`CheckOptions.sweep`), every repository
   * of that sweep; otherwise each plan repository the re-check swept again.
   */
  notes: RepoNote[]
  /** The archive option `check` was given. */
  archive?: ArchiveOptions | undefined
  /** Each repository the re-check judged rows of, with what became of its pull request lookup. */
  repos?: RepoInfo[] | undefined
}

// ── the re-check ───────────────────────────────────────────────────────────

interface Accepted {
  repo: string
  row: Row
  /** `discard-changes` was allowed: modified and untracked files may go. */
  discard: boolean
  /** `abandon-unmerged` was allowed: work no remote has may go. For a submodule's, see `abandonNamed`. */
  abandon: boolean
  /** `discard-changes` was allowed by name for the row, not only through the archive. */
  discardNamed: boolean
  /** `abandon-unmerged` was allowed by name for the row, not only through the archive. */
  abandonNamed: boolean
  /** The risks the row needs allowed: `discard-archived` where the archive covers one. */
  needs: Risk[]
}

/**
 * What `row` needs allowed, given `isAllowed`: the risks not granted
 * (`missing`, phrased as asked, `discard-archived` where the archive covers
 * one), the risks to ask for (`needs`), and whether the remove may discard
 * changes or abandon unmerged work.
 */
function judgeRisks(
  row: Row,
  isAllowed: (risk: Risk) => boolean,
  archive: ArchiveOptions | undefined,
  gitAt: (path: string) => Git,
): { missing: Risk[]; needs: Risk[]; discard: boolean; abandon: boolean } {
  const coverage = archive === undefined ? null : coverageOf(row, archive, gitAt)
  // `discard-archived` grants the risks the archive covers, and only those.
  const archived = (risk: Risk): boolean =>
    coverage?.covers.includes(risk) === true && isAllowed('discard-archived')
  const grants = (risk: Risk): boolean => isAllowed(risk) || archived(risk)
  const asked = (risk: Risk): Risk => (coverage?.covers.includes(risk) ? 'discard-archived' : risk)
  return {
    needs: [...new Set(row.risks.map(asked))],
    missing: [...new Set(row.risks.filter((risk) => !grants(risk)).map(asked))],
    discard: grants('discard-changes'),
    abandon: grants('abandon-unmerged'),
  }
}

/**
 * The plan repository's rows as they stand now, annotated as the sweep
 * annotated them, and, when it had to sweep again, that sweep's notes on what
 * it judged without. A sweep passed in reports its notes whole, in `recheck`.
 */
function resweep(
  repo: PlanRepo,
  plan: Plan,
  kinds: readonly Kind[],
  opts: CheckOptions,
  asked: Record<ProviderName, PrProvider>,
): { rows: Row[]; notes: string[]; info: RepoInfo } {
  const branchScoped = plan.options.branch !== null
  const given = opts.sweep?.repos.find((r) => r.repo?.root === repo.root)
  // An offline sweep read remote tips from disk, so it cannot stand in for
  // the re-check of remote rows: sweep again and ask the remote, so the
  // preview shows what the run will do.
  const readFromDisk =
    kinds.includes('remote') &&
    (given?.repo === undefined ||
      given.repo === null ||
      !judgedRemotes(given.repo).every((r) => given.repo!.fetchedRemotes.includes(r.name)))
  if (given !== undefined && given.error === null && !readFromDisk) {
    // Its notes are reported with the rest of that sweep's, by `recheck`.
    return { rows: holdFreedBranches([...given.rows], branchScoped), notes: [], info: given.repo! }
  }
  const swept = sweepRepo(repo.root, {
    ...opts,
    only: kinds,
    remotes: repo.remotes,
    against: plan.options.against ?? undefined,
    provider: plan.options.provider,
    fetch: repo.fetched,
    // Offline, the plan read tracking refs that can be stale; before anything
    // is deleted on the remote, ask the remote itself.
    liveRemoteTips: kinds.includes('remote'),
    branch: plan.options.branch ?? undefined,
    cwd: opts.cwd ?? process.cwd(),
    providers: asked,
  })
  if (swept.repo === null || swept.error !== null) {
    throw new Error(`${repo.root}: ${swept.error ?? 'could not read the repository'}`)
  }
  return { rows: swept.rows, notes: swept.notes, info: swept.repo }
}

interface Rechecked {
  accepted: Accepted[]
  dropped: Dropped[]
  /** Spared remote branches whose tips the run checks first. */
  verified: Accepted[]
  notes: RepoNote[]
  /** Each swept repository, by root. */
  infos: Map<string, RepoInfo>
  /** The approval's `aged` that the re-check still finds picked: not held, and not `keep` or `blocked`. */
  aged: PickedByAge[]
}

/**
 * Re-sweep, then split the selection into rows to run and rows dropped: the
 * selected rows, or every row that could run, and the picked rows, less the
 * spared. A row no one picked or selected by name runs only when the plan
 * judged it `delete` and the re-sweep still does. One picked by age runs while
 * the re-sweep judges it `review` or `delete`, and only when its pull requests
 * were checked (or `confirm-open-pr` is allowed): no one looked at it, so a
 * doubt about an open one is not theirs to have settled. Nor does it run once
 * its reflog has a newer entry than it was picked by.
 */
function recheck(plan: Plan, approval: ResolvedApproval, opts: CheckOptions): Rechecked {
  const chosen = new Set([...(approval.select ?? []), ...approval.pick].map(keyOf))
  const mustDelete = (s: Resolved): boolean => !chosen.has(keyOf(s))
  const aged = approval.aged ?? []
  const byAge = new Map(aged.map((a) => [keyOf(a), a]))
  const spared = new Set([...approval.spare, ...approval.spareMatched].map(keyOf))
  // By default every row that could run: a plan also holds the blocked and
  // structural rows, so a pick of one can be skipped with its reason.
  const base: Resolved[] =
    approval.select ??
    plan.repos.flatMap((r) => r.rows.filter(runnable).map((row) => ({ repo: r.root, id: row.id })))
  const selected = uniq([...base, ...approval.pick, ...aged]).filter((s) => !spared.has(keyOf(s)))
  const all = [...selected, ...approval.spare]
  const plannedRows = new Map(
    plan.repos.flatMap((r) => r.rows.map((row) => [keyOf({ repo: r.root, id: row.id }), row])),
  )
  const kindsIn = new Map<string, Set<Kind>>()
  for (const s of all) {
    const kinds = kindsIn.get(s.repo) ?? new Set<Kind>()
    kinds.add(parseRowId(s.id)!.kind)
    kindsIn.set(s.repo, kinds)
  }
  const currentRows = new Map<string, Row>()
  const infos = new Map<string, RepoInfo>()
  const notes: RepoNote[] = []
  // One set of providers for every repository, as a sweep has, so each host's
  // CLI is probed once.
  const asked = probedOnce(
    providers({ gh: ghClient(opts.cwd ?? process.cwd(), opts.gh), glab: opts.glab }),
  )
  for (const [root, wanted] of kindsIn) {
    const repo = plan.repos.find((r) => r.root === root)!
    // Only the kinds the selection is in: a plan of local rows need not
    // compare every remote branch again. A branch brings its worktrees, which
    // decide whether it is free to go or held.
    if (wanted.has('branch') && plan.options.only.includes('worktree')) wanted.add('worktree')
    const now = resweep(
      repo,
      plan,
      KINDS.filter((k) => wanted.has(k)),
      opts,
      asked,
    )
    infos.set(root, now.info)
    for (const row of now.rows) currentRows.set(keyOf({ repo: root, id: row.id }), row)
    for (const note of now.notes) notes.push({ repo: root, note })
  }
  const planned = (s: Resolved) => plannedRows.get(keyOf(s))!
  const current = (s: Resolved): Row | undefined => currentRows.get(keyOf(s))
  // A row the plan judged on a pull request the re-check could not look up
  // is not run on git evidence alone; the drop says which lookup it missed.
  const prLost = (s: Resolved, row: Row): string => {
    const { restsOnPr, fingerprint: was } = planned(s)
    // A plan that does not say which PR its verdict rests on: the one it saw.
    const number =
      restsOnPr === undefined || was['prState'] === 'OPEN' ? was['prNumber'] : restsOnPr
    if (typeof number !== 'number' || row.evidence.pr !== undefined) return ''
    const info = infos.get(s.repo)
    const provider =
      row.kind === 'remote'
        ? (info?.remotes.find((r) => r.name === row.evidence.remote)?.provider ?? null)
        : (info?.provider ?? null)
    const notAsked =
      info?.notAsked === undefined ? 'no provider was asked' : notAskedWhy(info.notAsked)
    const why = provider === null ? notAsked : prsUnchecked(provider)?.why
    return why === undefined
      ? `; PR #${number}, which the plan judged it on, was not found again`
      : `; PR #${number}, which the plan judged it on, could not be looked up again (${why})`
  }
  // What a dropped row's pull request did since the plan, in words: a null
  // that became a number says little on its own.
  const prMoved = (s: Resolved, row: Row): string => {
    const now = row.evidence.pr
    if (now === undefined || row.kind === 'worktree') return prLost(s, row)
    const { prNumber: number, prState: state } = planned(s).fingerprint
    if (number === now.number && state === now.state) return ''
    return typeof number === 'number'
      ? `; the plan saw PR #${number} (${String(state)}), and it now has PR #${now.number} (${now.state})`
      : `; it now has PR #${now.number} (${now.state}), which the plan did not know of`
  }
  // A refusal ends the check before its notes are shown, so it carries them.
  const alsoNoted = (root: string): string => {
    const said = notes.filter((n) => n.repo === root).map((n) => n.note)
    return said.length === 0 ? '' : ` (${said.join(' ')})`
  }

  // A spared remote branch is checked, not dropped: one that moved refuses the run.
  const verified: Accepted[] = []
  for (const s of approval.spare) {
    if (parseRowId(s.id)!.kind !== 'remote') continue
    const row = current(s)
    const plannedSha = planned(s).fingerprint['sha']
    if (row === undefined || row.kind !== 'remote') {
      throw new RepoCleanerError(
        'spared-changed',
        `spared ${s.id} is no longer on the remote; refusing to run${alsoNoted(s.repo)}`,
      )
    }
    if (typeof plannedSha !== 'string' || row.evidence.sha !== plannedSha) {
      throw new RepoCleanerError(
        'spared-changed',
        `spared ${s.id} moved since the plan (planned ${String(plannedSha)}, now ${row.evidence.sha}); refusing to run`,
      )
    }
    verified.push({
      repo: s.repo,
      row,
      discard: false,
      abandon: false,
      discardNamed: false,
      abandonNamed: false,
      needs: [],
    })
  }

  const accepted: Accepted[] = []
  const dropped: Dropped[] = []
  for (const s of selected) {
    const drop = (reason: Dropped['reason'], detail: string): void => {
      dropped.push({ repo: s.repo, row: s.id, reason, detail })
    }
    const row = current(s)
    if (row === undefined) {
      drop('gone', 'no longer in the sweep')
      continue
    }
    if (!runnable(row)) {
      drop(row.verdict === 'blocked' ? 'blocked' : 'keep', row.why)
      continue
    }
    const pickedBy = mustDelete(s) ? byAge.get(keyOf(s)) : undefined
    const agedReview = pickedBy !== undefined && row.verdict === 'review'
    if (mustDelete(s) && row.verdict !== 'delete' && !agedReview) {
      drop('needs-pick', `${row.verdict}: ${row.why}${prLost(s, row)}; pick it to run it`)
      continue
    }
    // A row can turn `delete` by waiting (a detached worktree's idle days):
    // whoever read the plan was told it would stay.
    const plannedAs = planned(s).verdict
    if (mustDelete(s) && pickedBy === undefined && plannedAs !== 'delete') {
      drop(
        'needs-pick',
        `planned as ${plannedAs}, now ${row.verdict}: ${row.why}; pick it to run it`,
      )
      continue
    }
    if (movedSince(planned(s), row)) {
      const was = JSON.stringify(planned(s).fingerprint)
      const now = JSON.stringify(fingerprint(row))
      drop('changed', `planned ${was}, now ${now}${prMoved(s, row)}`)
      continue
    }
    // The fingerprint has the sha, which a branch moved and moved back, or made
    // again, still has.
    const usedNow = row.kind === 'branch' ? row.evidence.lastUsed : undefined
    if (
      pickedBy !== undefined &&
      usedNow !== undefined &&
      Date.parse(usedNow) > Date.parse(pickedBy.lastUsed ?? pickedBy.lastCommit)
    ) {
      drop('changed', `picked by age, and used since the plan (${usedNow})`)
      continue
    }
    const judged = judgeRisks(
      row,
      (risk) => allowed(approval.allow, s, risk),
      opts.archive,
      (path) => gitClient(path, opts.git),
    )
    // Judged on this sweep's own lookup, whatever the plan's found.
    const prDoubt =
      pickedBy === undefined ? null : localPrDoubt(infos.get(s.repo)!, plan.options.provider)
    if (prDoubt !== null) judged.needs = [...new Set<Risk>([...judged.needs, 'confirm-open-pr'])]
    const prUnconfirmed = prDoubt !== null && !allowed(approval.allow, s, 'confirm-open-pr')
    if (judged.missing.length > 0 || prUnconfirmed) {
      const missing = new Set<Risk>([
        ...judged.missing,
        ...(prUnconfirmed ? (['confirm-open-pr'] as const) : []),
      ])
      drop('not-allowed', `needs ${[...missing].join(', ')}${prUnconfirmed ? `: ${prDoubt}` : ''}`)
      continue
    }
    accepted.push({
      repo: s.repo,
      row,
      discard: judged.discard,
      abandon: judged.abandon,
      discardNamed: allowed(approval.allow, s, 'discard-changes'),
      abandonNamed: allowed(approval.allow, s, 'abandon-unmerged'),
      needs: judged.needs,
    })
  }
  const resolveAlias = sshAliasResolver(opts.ssh)
  const namesOf = remoteNames(plan, gitClient(opts.cwd ?? process.cwd(), opts.git), resolveAlias)
  const unique = onePerRemoteBranch({ accepted, verified }, namesOf)
  dropped.push(...unique.dropped)
  // A worktree judged safe because remote branches hold its HEAD loses that
  // cover when the same run deletes every one of them, through whichever
  // checkout or remote. A duplicate row is deleted by the row it repeats, so
  // it counts; one spared through another checkout stays.
  const spare = new Set(
    unique.dropped.filter((d) => d.reason === 'spared').map((d) => `${d.repo}\0${d.row}`),
  )
  const deleted = accepted.flatMap((a) =>
    a.row.kind === 'remote' && !spare.has(keyOf({ repo: a.repo, id: a.row.id }))
      ? [{ repo: a.repo, remote: a.row.evidence.remote, branch: a.row.evidence.branch }]
      : [],
  )
  /** The checkout that deletes the branch `name` (`origin/topic`) of `repo` tracks; null when none does. */
  const deleterOf = (repo: string, name: string): string | null => {
    const at = deleted.filter((d) => name.endsWith(`/${d.branch}`))
    if (at.length === 0) return null
    if (at.some((d) => d.repo === repo && name === `${d.remote}/${d.branch}`)) return repo
    const remote = remoteOf(name, infos.get(repo)!.allRemotes)
    if (remote === null) return null
    const { fetches } = namesOf(repo, remote)
    const found = at.find(
      (d) =>
        name === `${remote}/${d.branch}` &&
        namesOf(d.repo, d.remote).pushes.some((p) =>
          fetches.some((f) => mayDeleteFrom(p, f, resolveAlias)),
        ),
    )
    return found?.repo ?? null
  }
  const stillCovered: Accepted[] = []
  for (const a of unique.accepted) {
    const from =
      a.row.kind === 'worktree' && !a.abandon ? (a.row.evidence.recoverableFrom ?? []) : []
    const by = from.map((name) => deleterOf(a.repo, name))
    if (from.length === 0 || by.includes(null)) {
      stillCovered.push(a)
      continue
    }
    const others = [...new Set(by)].filter((root) => root !== a.repo)
    dropped.push({
      repo: a.repo,
      row: a.row.id,
      reason: 'not-allowed',
      detail: `needs abandon-unmerged: this run also deletes ${from.join(', ')}${others.length === 0 ? '' : ` (from ${others.join(', ')})`}, the only remote copies of its HEAD`,
    })
  }
  // A branch freed by its worktree's removal goes only with that worktree.
  const leaving = new Set(
    stillCovered.filter((a) => a.row.kind === 'worktree').map((a) => a.row.name),
  )
  const kept: Accepted[] = []
  for (const a of stillCovered) {
    const worktree = a.row.kind === 'branch' ? a.row.evidence.worktree : undefined
    if (worktree === undefined || leaving.has(worktree)) {
      kept.push(a)
      continue
    }
    dropped.push({
      repo: a.repo,
      row: a.row.id,
      reason: 'held',
      detail: `checked out in ${worktree}, which this run does not remove`,
    })
  }
  // Not the rows a worktree this run leaves holds: those were never going.
  const agedNow = aged.filter((a) => {
    const row = current(a)
    if (row === undefined || !runnable(row) || row.verdict === 'keep') return false
    const worktree = row.kind === 'branch' ? row.evidence.worktree : undefined
    return worktree === undefined || leaving.has(worktree)
  })
  // A sweep passed in speaks for every repository it read, selected or not: a
  // repository with nothing to run is where a missing listing matters most.
  return {
    accepted: kept,
    dropped,
    verified,
    infos,
    aged: agedNow,
    notes: opts.sweep === undefined ? notes : uniqueNotes([...sweepNotes(opts.sweep), ...notes]),
  }
}

/** Notes once each: a repository the given sweep read offline is swept again, and can repeat one. */
function uniqueNotes(notes: readonly RepoNote[]): RepoNote[] {
  const seen = new Set<string>()
  return notes.filter((n) => {
    const key = `${n.repo}\0${n.note}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// ── one row per remote branch ──────────────────────────────────────────────

/**
 * What a remote's repository is called, read once per checkout and remote.
 * `canonical` is the plan's: the provider's name for the repository the remote
 * fetches from, after a rename.
 */
interface RemoteNames {
  /**
   * One string for where a delete goes, so two clones that push to the same
   * repository agree. Null when git reports no push URL; such a row is never
   * treated as a duplicate.
   */
  pushKey: string | null
  /** The names of every repository a delete reaches. */
  pushes: RepositoryName[]
  /** The names of the repository its tracking refs are read from. */
  fetches: RepositoryName[]
}

/** Reads {@link RemoteNames} from `plan` and the URLs git uses (`remote get-url`, with `insteadOf` applied). */
function remoteNames(
  plan: Plan,
  git: Git,
  resolveAlias: SshAliasResolver,
): (repo: string, remote: string) => RemoteNames {
  const read = new Map<string, RemoteNames>()
  return (repo, remote) => {
    const at = `${repo}\0${remote}`
    const known = read.get(at)
    if (known !== undefined) return known
    const urlsOf = (push: boolean): string[] => {
      const urls = git.at(repo).try.remoteGetUrls(remote, push ? { push } : {})
      return urls.ok && urls.value !== null ? urls.value : []
    }
    const push = urlsOf(true)
    const pushes = push.map((url) => nameFromUrl(url, repo))
    // `git fetch` reads the first URL only; a push goes to every one.
    const fetches = urlsOf(false)
      .slice(0, 1)
      .map((url) => nameFromUrl(url, repo))
    const canonical = plan.repos.find((r) => r.root === repo)?.canonical?.[remote]
    const keys = push.map(
      (url) =>
        repositoryAddress(url) ??
        networkRemoteKey(url) ??
        resolve(repo, url.trim().replace(/^file:\/\/(localhost)?/i, '')),
    )
    let pushKey = push.length === 0 ? null : [...new Set(keys)].sort().join('\n')
    if (canonical !== undefined) {
      const name = nameFromCanonical(canonical)
      // The canonical name is the fetch URL's: a remote that pushes elsewhere deletes elsewhere.
      const same = pushes.filter((p) =>
        fetches.some((f) => mayBeSameRepository(p, f, resolveAlias)),
      )
      if (same.length > 0) pushes.push(name)
      if (same.length > 0 && push.length === 1) pushKey = canonicalAddress(canonical)
      fetches.push(name)
    }
    const names = { pushKey, pushes, fetches }
    read.set(at, names)
    return names
  }
}

/**
 * Keep the first row for each remote branch. Two clones of one remote each
 * list its branches; deleting one twice would find it gone the second time, so
 * the later row is dropped as `duplicate`, and one spared through
 * another clone as `spared`.
 */
function onePerRemoteBranch(
  r: Pick<Rechecked, 'accepted' | 'verified'>,
  namesOf: (repo: string, remote: string) => RemoteNames,
): { accepted: Accepted[]; dropped: Dropped[] } {
  const branchKey = (a: Accepted): string | null => {
    if (a.row.kind !== 'remote') return null
    const { pushKey } = namesOf(a.repo, a.row.evidence.remote)
    return pushKey === null ? null : `${pushKey}\0${a.row.evidence.branch}`
  }
  const sparedAt = new Map<string, string>()
  for (const a of r.verified) {
    const key = branchKey(a)
    if (key !== null) sparedAt.set(key, a.repo)
  }
  const seen = new Map<string, string>()
  const kept: Accepted[] = []
  const extra: Dropped[] = []
  for (const a of r.accepted) {
    if (a.row.kind !== 'remote') {
      kept.push(a)
      continue
    }
    const key = branchKey(a)
    const spared = key === null ? undefined : sparedAt.get(key)
    if (spared !== undefined) {
      extra.push({
        repo: a.repo,
        row: a.row.id,
        reason: 'spared',
        detail: `the same remote branch is spared through ${spared}`,
      })
      continue
    }
    const first = key === null ? undefined : seen.get(key)
    if (first !== undefined) {
      extra.push({
        repo: a.repo,
        row: a.row.id,
        reason: 'duplicate',
        detail: `the same remote branch is deleted from ${first}`,
      })
      continue
    }
    if (key !== null) seen.set(key, a.repo)
    kept.push(a)
  }
  return { accepted: kept, dropped: extra }
}

// ── steps ──────────────────────────────────────────────────────────────────

function pending(
  repo: string,
  row: RowId,
  action: Step['action'],
  command: string,
  expectedSha: string | null = null,
): Step {
  return {
    repo,
    row,
    action,
    command,
    expectedSha,
    result: 'pending',
    error: null,
    verification: null,
  }
}

function verifyStep({ repo, row }: Accepted): Step {
  const r = row as RemoteRow
  return pending(
    repo,
    r.id,
    'verify-remote',
    shellJoin(['git', 'ls-remote', r.evidence.remote, `refs/heads/${r.evidence.branch}`]),
    r.evidence.sha,
  )
}

function stepsFor({ repo, row }: Accepted): Step[] {
  switch (row.kind) {
    case 'worktree': {
      // The row's own commands: a stale lock's unlock, then the remove or prune.
      const commands = worktreeCommands(
        repo,
        row.evidence,
        row.action === 'prune' ? 'prune' : 'remove',
      )
      const last = commands.at(-1)!
      return [
        ...(commands.length > 1 ? [pending(repo, row.id, 'unlock-worktree', commands[0]!)] : []),
        pending(repo, row.id, row.action === 'prune' ? 'prune-worktrees' : 'remove-worktree', last),
      ]
    }
    case 'branch':
      return [
        pending(
          repo,
          row.id,
          'delete-branch',
          localDeleteCommand(row.name, row.evidence.sha),
          row.evidence.sha,
        ),
      ]
    case 'remote':
      return [
        pending(
          repo,
          row.id,
          'delete-remote',
          remoteDeleteCommand(row.evidence.remote, row.evidence.branch, row.evidence.sha),
          row.evidence.sha,
        ),
      ]
  }
}

interface Planned {
  steps: Array<[Step, Accepted | null]>
  dropped: Dropped[]
  accepted: Accepted[]
  /** Worktrees this run removes or prunes, by resolved path. */
  removedHere: Set<string>
  notes: RepoNote[]
  /** As {@link Rechecked}'s. */
  aged: PickedByAge[]
  repos: RepoInfo[]
  /** The rows each `archive` step holds, and where it pushes them. */
  archives: Map<Step, ArchiveJob>
}

interface ArchiveJob {
  jobs: ArchiveRowJob[]
  remote: string
  defaultRef: string
}

function planSteps(plan: Plan, approval: ResolvedApproval, opts: CheckOptions): Planned {
  const cwd = opts.cwd ?? process.cwd()
  const git = gitClient(cwd, opts.git)
  const rechecked = recheck(plan, approval, opts)
  const dropped = [...rechecked.dropped]
  // A worktree whose directory is left without its `.git` goes only by the
  // repository-wide `git worktree prune`, which drops every gone worktree.
  // It runs last, and only while every other gone worktree it would drop goes
  // in this run anyway: a prune must not take a row the run did not select.
  const removedHere = new Set(
    rechecked.accepted.filter((a) => a.row.kind === 'worktree').map((a) => resolve(a.row.name)),
  )
  const accepted = rechecked.accepted.filter((a) => {
    if (!prunesAll(a.row)) return true
    let detail: string
    try {
      // Not `mustList`: a lock this process left on the row comes off only at its step.
      const others = pruneCollateral(git.at(a.repo), removedHere, a.row.name, false)
      if (others.length === 0) return true
      detail = `pruning it would also drop ${others.join(', ')}, which this run does not remove`
    } catch (err) {
      if (!(err instanceof Refusal)) throw err
      detail = err.message.replace(/^refused: /, '')
    }
    dropped.push({ repo: a.repo, row: a.row.id, reason: 'blocked', detail })
    return false
  })
  const ordered = KINDS.flatMap((kind) => {
    const of = accepted.filter((a) => a.row.kind === kind)
    return [...of.filter((a) => !prunesAll(a.row)), ...of.filter((a) => prunesAll(a.row))]
  })
  const archives = new Map<Step, ArchiveJob>()
  const archiveSteps: Array<[Step, Accepted | null]> = []
  if (opts.archive !== undefined) {
    for (const root of new Set(ordered.map((a) => a.repo))) {
      const members = ordered.filter((a) => a.repo === root && mayContribute(a.row))
      if (members.length === 0) continue
      const info = rechecked.infos.get(root)!
      if (info.remote === null) {
        throw new RepoCleanerError('conflict', noRemote(root))
      }
      const step = pending(
        root,
        members[0]!.row.id,
        'archive',
        shellJoin(['git', 'push', info.remote, 'refs/heads/archive/<repo>-local-<date>']),
      )
      archives.set(step, {
        remote: info.remote,
        defaultRef: refOf(landedFor(info)),
        jobs: members.map((a) => ({ id: a.row.id, row: a.row, discardAllowed: a.discardNamed })),
      })
      archiveSteps.push([step, null])
    }
  }
  const steps: Array<[Step, Accepted | null]> = [
    // Spared tips first: one that moved stops the run before anything is deleted.
    ...rechecked.verified.map((a): [Step, Accepted | null] => [verifyStep(a), a]),
    // Then the archives: a push that fails stops its repository's deletes.
    ...archiveSteps,
    ...ordered.flatMap((a) => stepsFor(a).map((step): [Step, Accepted | null] => [step, a])),
  ]
  const { notes, aged, infos } = rechecked
  const repos = [...infos.values()]
  return { steps, dropped, accepted: ordered, removedHere, notes, aged, repos, archives }
}

const NONE: ReadonlySet<string> = new Set()

/**
 * Take off each lock in `held` that is still as this process took it; one
 * another tool took meanwhile stays. Returns the paths whose lock could not
 * be taken off.
 */
function release(at: Git, held: ReadonlyArray<{ path: string; reason: string }>): string[] {
  if (held.length === 0) return []
  let now: Map<string, string | null>
  try {
    now = new Map(at.worktrees().map((w) => [resolve(w.path), w.locked ? w.lockReason : null]))
  } catch {
    return held.map((h) => h.path)
  }
  const stuck: string[] = []
  for (const { path, reason } of held) {
    if (now.get(resolve(path)) !== reason) continue
    try {
      at.worktreeUnlock(path)
    } catch {
      stuck.push(path)
    }
  }
  return stuck
}

/** A worktree row whose deletion takes the repository-wide prune: its directory is left without its `.git`. */
function prunesAll(row: Row): boolean {
  return row.kind === 'worktree' && row.action === 'prune' && row.evidence.directoryLeft === true
}

/** One record `git worktree prune` would drop. */
export interface PrunableWorktree {
  /** Its folder under the repository's `worktrees/`. */
  id: string
  /** That folder, absolute. */
  admin: string
  /** The checkout its `gitdir` file names; null when the file is missing or empty, so git lists no path for it. */
  path: string | null
  /** Why git drops it, as git says. */
  reason: string
}

/** `git worktree prune --verbose --dry-run` printed a line {@link prunableWorktrees} cannot read. */
export class PruneListUnreadable extends Error {
  override name = 'PruneListUnreadable'
  /** The first line not read. */
  readonly line: string
  constructor(line: string) {
    super(`git worktree prune --dry-run printed a line not understood: ${JSON.stringify(line)}`)
    this.line = line
  }
}

/**
 * What a `git worktree prune` in `at` would drop now, as git itself says:
 * typed-git's `worktreePrune({ dryRun: true, strict: true })`, which runs
 * `git worktree prune --verbose --dry-run` with `LC_ALL=C` because git
 * translates its lines. Unlike `git worktree list`, this shows a record whose
 * `gitdir` file is missing, which the prune drops though its checkout may be
 * intact. A locked worktree is not in it. git prints its `Removing
 * worktrees/<id>: <reason>` lines on stdout (git 2.34) or stderr (2.35 and
 * later); both streams are read, and any other non-blank line on either
 * throws {@link PruneListUnreadable}, naming the first.
 */
export function prunableWorktrees(at: Git): PrunableWorktree[] {
  let pruned: PrunedWorktree[]
  try {
    pruned = at.worktreePrune({ dryRun: true, strict: true })
  } catch (err) {
    throw unreadablePrune(err) ?? err
  }
  const common = at.gitCommonDir()
  if (common === null) throw new Error(`${at.cwd} is not in a git repository`)
  return pruned.map(({ name, reason }): PrunableWorktree => {
    const admin = join(common, 'worktrees', name)
    let gitdir = ''
    try {
      gitdir = readFileSync(join(admin, 'gitdir'), 'utf8').trim()
    } catch {
      // No gitdir file: git knows no checkout for it.
    }
    // A relative gitdir (`worktree.useRelativePaths`) is relative to its admin folder.
    const path = gitdir === '' ? null : resolve(admin, gitdir, '..')
    return { id: name, admin, path, reason }
  })
}

/**
 * The {@link PruneListUnreadable} for a strict dry run whose output typed-git
 * could not read, naming the line its failure names in `unreadable`. `null`
 * when git itself failed, which is thrown as it is.
 */
function unreadablePrune(err: unknown): PruneListUnreadable | null {
  const line = (failureOf(err) as GitFailure | null)?.unreadable
  return line === undefined ? null : new PruneListUnreadable(line)
}

/**
 * What a `git worktree prune` in `at` would drop besides the worktrees in
 * `removed`, by path, or by its admin folder for a record that names no path.
 * `own` is the worktree the prune is for. At the step, its own lock off, git
 * must list it (`mustList`), or its answer was not understood and the prune is
 * refused (`prune-unreadable`), as it is for a line that cannot be read.
 */
function pruneCollateral(
  at: Git,
  removed: ReadonlySet<string>,
  own: string,
  mustList = true,
): string[] {
  let found: PrunableWorktree[]
  try {
    found = prunableWorktrees(at)
  } catch (err) {
    if (!(err instanceof PruneListUnreadable)) throw err
    throw new Refusal(`refused: ${err.message}`, { code: 'prune-unreadable', path: own })
  }
  if (mustList && !found.some((w) => w.path !== null && resolve(w.path) === resolve(own))) {
    throw new Refusal(
      `refused: git worktree prune --dry-run does not list ${own}, so what a prune would drop is not known`,
      { code: 'prune-unreadable', path: own },
    )
  }
  return found
    .filter((w) => w.path === null || !removed.has(resolve(w.path)))
    .map((w) => w.path ?? w.admin)
}

/** Plan repositories kept in the remote URL cache must still push only where they fetch from. */
function checkMirrors(plan: Plan, cacheDir: string): void {
  for (const repo of plan.repos) {
    if (!nodeGuard.contains(cacheDir, repo.root)) continue
    const problem = mirrorProblem(repo.root)
    if (problem !== null) throw new RepoCleanerError('bad-plan', `${problem}; refusing to run`)
  }
}

/**
 * What running `plan` under `approval` would do now: sweeps every repository
 * the selection is in again (or reads `opts.sweep`), and returns the steps
 * and the rows dropped, with why. Deletes nothing.
 *
 * @throws RepoCleanerError for an approval that contradicts itself, names a
 *   row the plan does not have or names one ambiguously, or spares a remote
 *   branch that moved. A plain `Error`, naming the repository, when the
 *   re-check cannot read one: a failed fetch, or a remote `ls-remote` cannot
 *   reach. Nothing has been touched.
 */
export function check(plan: Plan, approval: Approval, opts: CheckOptions = {}): Preview {
  const cwd = opts.cwd ?? process.cwd()
  checkMirrors(plan, opts.cacheDir ?? defaultCacheDir())
  const resolved = resolveApproval(plan, approval, cwd)
  if (opts.archive === undefined && resolved.allow.some((a) => a.risk === 'discard-archived')) {
    throw new RepoCleanerError('conflict', '--allow discard-archived has no effect without archive')
  }
  const { steps, dropped, accepted, notes, aged, repos } = planSteps(plan, resolved, opts)
  for (const [step] of steps) step.result = 'would-run'
  const unusedAllows = resolved.allow
    .filter(
      (a) =>
        !accepted.some(
          (row) =>
            (row.needs.includes(a.risk) || row.row.risks.includes(a.risk)) &&
            (a.row === null || same(a.row, { repo: row.repo, id: row.row.id })),
        ),
    )
    .map((a) => ({ risk: a.risk, row: a.row?.id ?? null }))
  return {
    plan,
    approval: { ...resolved, aged },
    steps: steps.map(([s]) => s),
    dropped,
    unusedAllows,
    notes,
    archive: opts.archive,
    repos,
  }
}

// ── the run ────────────────────────────────────────────────────────────────

/**
 * Refuse while a process other than an idle shell works inside `path`. Reads
 * the process table afresh; a table that cannot be read refuses too.
 */
function assertNoLiveProcess(path: string, probe: ProcessProbe): void {
  let busy
  try {
    busy = busyHolders(probe.holders(path, { fresh: true }))
  } catch (err) {
    throw new Refusal(`refused: cannot tell whether a process runs in ${path}: ${errorText(err)}`, {
      code: 'process-unknown',
      path,
    })
  }
  if (busy.length > 0) {
    throw new Refusal(`refused: running in ${path}: ${busy.map(describeHolder).join(', ')}`, {
      code: 'live-process',
      path,
      processes: busy.map(({ command, pid, args, app }) => ({
        command,
        pid,
        ...(args === undefined ? {} : { args }),
        ...(app === undefined ? {} : { app }),
      })),
    })
  }
}

/**
 * Refuse a remove that would now lose something not allowed, read afresh. No
 * remove is safe with a repository inside the worktree or edits hidden by
 * index flags, and each submodule must be clean (or `discard-changes`
 * allowed), pushed (or `abandon-unmerged`) and readable: git's own check sees
 * none of these where the submodule is not checked out. A forced remove skips
 * git's check altogether, so for one the worktree's own files must be clean
 * too, unless `discard-changes` was allowed. For submodules a grant through the
 * archive does not count: it holds nothing of them.
 */
function assertSafeToRemove(path: string, git: Git, a: Accepted, force: boolean): void {
  const reasons: string[] = []
  const report = inspectSubmodules(git, path, {
    judged: (a.row.evidence as WorktreeEvidence).submodules,
  })
  if (force && !a.discard && report.worktreeDirtyFiles > 0) {
    reasons.push(
      `${path} has ${report.worktreeDirtyFiles} modified or untracked file(s) since the sweep`,
    )
  }
  if (report.error === null) {
    try {
      const own = readIndexHazards(git.at(path), path)
      if (own.nestedRepositories.length > 0) {
        reasons.push(`${path} holds nested repositories (${own.nestedRepositories.join(', ')})`)
      }
      if (own.hiddenIndexPaths.length > 0) reasons.push(`${path} hides edits behind index flags`)
    } catch (err) {
      reasons.push(`could not read the worktree (${readErrorText(err)})`)
    }
  }
  reasons.push(...movedSubmodules(report, a))
  reasons.push(...submoduleHazards(report, { discard: a.discardNamed, abandon: a.abandonNamed }))
  if (reasons.length > 0) {
    throw new Refusal(`refused: ${reasons.join('; ')}`, { code: 'unsafe-force', path, reasons })
  }
}

/**
 * One sentence for each submodule in `report` whose HEAD moved since the row was
 * judged: a commit it left behind may be in no ref, so `submoduleHazards` does
 * not see it. None with `abandon-unmerged` allowed by name, which lets such
 * commits go, or for evidence that has no `headReflog`.
 */
function movedSubmodules(report: SubmoduleReport, a: Accepted): string[] {
  const { headReflog, submodules = [] } = a.row.evidence as WorktreeEvidence
  if (a.abandonNamed || headReflog === undefined) return []
  return report.submodules
    .filter(
      (now) =>
        now.headReflog !== null &&
        !submodules.some(
          (was) => was.path === now.path && !headsMoved(was.headReflog, now.headReflog),
        ),
    )
    .map((s) => `HEAD of submodule ${s.path} moved since the sweep`)
}

/**
 * Refuse a remove that would now lose what the judged row did not show: a git
 * operation begun in the worktree since, a HEAD that moved since, or commits a
 * detached HEAD was at in between. Only the worktree holds those.
 */
function assertNotWorkedOn(at: Git, e: WorktreeEvidence): void {
  const { path } = e
  const gitDir = at.gitDir()
  if (gitDir === null) throw new Error(`cannot find the git dir of ${path}`)
  const begun = operationsIn(gitDir).filter((o) => e.operations?.includes(o) !== true)
  if (begun.length > 0) {
    throw new Refusal(`refused: ${operationsPhrase(begun)} in ${path}`, {
      code: 'operation-in-progress',
      path,
      operations: begun,
    })
  }
  const head = at.resolveRef('HEAD')
  const moved = (how: string): Refusal =>
    new Refusal(`refused: HEAD of ${path} ${how}`, {
      code: 'head-moved',
      path,
      expected: e.head,
      head,
    })
  if (!e.detached) {
    // Not `headRef`, which fails when the branch is gone.
    if (at.symbolicRef('HEAD') === null) {
      throw moved(`was detached at ${head}, judged on ${e.branch ?? 'a branch'}`)
    }
    // Moved and back on a branch: a commit made in between may be in no ref.
    if (e.headReflog === undefined) return
    const now = readHeadReflog(at, gitDir)
    if (now === null) throw moved('has a reflog that cannot be read')
    if (headsMoved(e.headReflog, now)) throw moved('moved since it was judged')
    return
  }
  if (head !== e.head) throw moved(`moved to ${head}, judged at ${e.head}`)
  // It can have left and come back: what it left behind is in its reflog alone.
  if (e.reflogOnlyCommits === null) return
  const only = reflogOnlyCommits(at, gitDir, head)
  if (only === null) throw moved('has a reflog that can no longer be read')
  const left = only.filter((c) => e.reflogOnlyCommits?.includes(c.sha) !== true)
  if (left.length > 0) {
    throw moved(`left ${left.map((c) => c.sha).join(', ')} since, which only its reflog holds`)
  }
}

/**
 * Whether `step` cannot run once `prior`, an earlier step, failed or was
 * skipped. Only steps in the same repository can depend on each other, and
 * `a` and `priorA` are the rows the two steps act on:
 *
 *   - every non-archive step waits on a failed archive push in its repository;
 *   - a worktree's remove or prune waits on its unlock;
 *   - a branch delete waits on the removal of the worktree that holds the branch;
 *   - the repository-wide prune waits on every worktree step in the repository,
 *     since it counted on each removal;
 *   - a remote delete waits on the delete of the same branch's local copy.
 */
function dependsOn(step: Step, a: Accepted | null, prior: Step, priorA: Accepted | null): boolean {
  // A failed archive push stops the repository's deletes: nothing is
  // removed that was not saved.
  if (prior.action === 'archive' && step.action !== 'archive' && step.repo === prior.repo) {
    return true
  }
  if (a === null || priorA === null || step.repo !== prior.repo) return false
  const row = a.row
  const was = priorA.row
  const worktreeStep = (s: Step): boolean =>
    s.action === 'unlock-worktree' ||
    s.action === 'remove-worktree' ||
    s.action === 'prune-worktrees'
  if (step.action === 'remove-worktree' || step.action === 'prune-worktrees') {
    if (prior.action === 'unlock-worktree' && row.id === was.id) return true
    return prunesAll(row) && worktreeStep(prior)
  }
  if (step.action === 'delete-branch') {
    return (
      worktreeStep(prior) &&
      was.kind === 'worktree' &&
      row.kind === 'branch' &&
      was.evidence.branch === row.name
    )
  }
  if (step.action === 'delete-remote') {
    return (
      prior.action === 'delete-branch' &&
      row.kind === 'remote' &&
      was.kind === 'branch' &&
      row.evidence.branch === was.name
    )
  }
  return false
}

/** A remote step that found the branch already gone: its verification, marked so. */
class Gone {
  constructor(readonly verification: string) {}
}

/** A remote's default branch: the whole ref its HEAD names, and the commit that is at. */
interface RemoteMain {
  ref: string
  sha: string
}

/**
 * What `remote` lists now: its default branch, or null where HEAD names no
 * branch that is there; and whether it lists `branch`, a whole ref too. HEAD is
 * the one symbolic ref every git protocol version reports.
 */
function askRemote(
  at: Git,
  remote: string,
  branch?: string,
): { main: RemoteMain | null; lists: boolean } {
  const { stdout } = at.rawChecked([
    'ls-remote',
    '--symref',
    '--',
    remote,
    'HEAD',
    ...(branch === undefined ? [] : [branch]),
  ])
  const rows = stdout.split('\n').map((line) => line.split('\t'))
  const shown = (name: string): string[] =>
    rows.flatMap(([value = '', ref]) => (ref === name ? [value] : []))
  const ref = shown('HEAD').find((v) => v.startsWith('ref: '))
  const sha = shown('HEAD').find((v) => !v.startsWith('ref: '))
  return {
    main: ref === undefined || sha === undefined ? null : { ref: ref.slice('ref: '.length), sha },
    lists: branch !== undefined && shown(branch).length > 0,
  }
}

/**
 * Run one step, then confirm it took. Throws with the reason on failure.
 */
function execute(
  step: Step,
  a: Accepted | null,
  git: Git,
  probe: ProcessProbe,
  removedHere: ReadonlySet<string>,
  /** Worktrees whose records a prune keeps, by resolved path. */
  keep: ReadonlySet<string>,
  /** A directory's size on disk, null when it could not be read. */
  measure: (path: string) => number | null,
  archive: {
    job: ArchiveJob | undefined
    options: ArchiveOptions | undefined
    now: Date
    /** Each archived worktree's stamp, by `<repo>\0<row>`. */
    stamps: Map<string, string>
  },
  /** Each remote's default branch as last asked, by `<repo>\0<remote>`. */
  mains: Map<string, RemoteMain | null>,
): string | Gone {
  const at = git.at(step.repo)
  const remoteTip = (remote: string, ref: string) =>
    at.lsRemote(remote, ref).find((r) => r.ref === ref)
  const registered = (path: string): boolean =>
    at.worktrees().some((w) => resolve(w.path) === resolve(path))
  const row = a?.row

  switch (step.action) {
    case 'archive': {
      if (archive.job === undefined || archive.options === undefined) {
        throw new Error('archive without its rows')
      }
      const { remote, defaultRef, jobs } = archive.job
      const { record, stamps } = pushArchive(
        at,
        remote,
        defaultRef,
        jobs,
        archive.options,
        archive.now,
      )
      for (const [id, stamp] of stamps) archive.stamps.set(`${step.repo}\0${id}`, stamp)
      if (record === null) return 'nothing to archive'
      step.archive = record
      step.command = shellJoin(['git', 'push', remote, `${record.sha}:${record.ref}`])
      return `${record.ref} lists ${record.sha}`
    }
    case 'unlock-worktree': {
      if (row?.kind !== 'worktree') throw new Error('unlock without a worktree')
      const path = row.name
      // The sweep that accepted this row is behind us; ask again just before
      // acting, so an owner that came back keeps its lock.
      const owner = parseLockOwner(row.evidence.lockReason ?? null)
      if (owner === null) {
        throw new Refusal(`refused: lock on ${path} names no owner`, {
          code: 'lock-no-owner',
          path,
        })
      }
      const ours = isOwnPruneHold(row.evidence.lockReason)
      if (!ours && probe.alive(owner.pid, owner.startedAt)) {
        throw new Refusal(`refused: lock owner pid ${owner.pid} is alive`, {
          code: 'lock-owner-alive',
          path,
          pid: owner.pid,
        })
      }
      if (row.evidence.onDisk !== false) assertNoLiveProcess(path, probe)
      at.worktreeUnlock(path)
      const entry = at.worktrees().find((w) => resolve(w.path) === resolve(path))
      if (entry?.locked === true) throw new Error(`still locked: ${path}`)
      return 'lock owner dead, unlocked'
    }
    case 'prune-worktrees': {
      if (row?.kind !== 'worktree') throw new Error('prune without a worktree')
      // Its record is gone already, as after an earlier prune.
      if (!registered(row.name)) return new Gone('no longer registered')
      // A lock this process took for another's prune and could not take off.
      const self = at.worktrees().find((w) => resolve(w.path) === resolve(row.name))
      if (self?.locked === true && isOwnPruneHold(self.lockReason)) at.worktreeUnlock(row.name)
      // A worktree whose directory is gone goes on its own.
      if (row.evidence.directoryLeft !== true) {
        // Judged with no directory, so nobody looked at what is in this one.
        if (mayExist(row.name)) {
          const reason = `${row.name} is there again`
          throw new Refusal(`refused: ${reason}`, {
            code: 'unsafe-force',
            path: row.name,
            reasons: [reason],
          })
        }
        at.worktreeRemove(row.name)
        if (registered(row.name)) throw new Error('still registered after remove')
        return 'unregistered'
      }
      // `git worktree prune` drops every record git finds broken, not just
      // this row's; git is asked what it would drop, so one that broke since
      // the check, or one `git worktree list` does not show, is not taken.
      const collateral = pruneCollateral(at, removedHere, row.name)
      const refuse = (others: string[]): never => {
        throw new Refusal(`refused: pruning would also drop ${others.join(', ')}`, {
          code: 'prune-drops-others',
          others,
        })
      }
      const others = collateral.filter((p) => !keep.has(resolve(p)))
      if (others.length > 0) refuse(others)
      // The caller's other rows keep their records: prune skips a locked
      // worktree. Only the locks taken here, and still as taken, are released.
      // A lock left behind names this process: the next clean of this process
      // takes it off, and a later process finds its owner gone.
      const held: Array<{ path: string; reason: string }> = []
      const stuck: string[] = []
      try {
        for (const path of collateral) {
          const reason = pruneHoldReason()
          at.worktreeLock(path, { reason })
          held.push({ path, reason })
        }
        // What the prune drops now, as git says: this row alone, and listed.
        const left = pruneCollateral(at, removedHere, row.name)
        if (left.length > 0) refuse(left)
        at.worktreePrune()
      } finally {
        stuck.push(...release(at, held))
      }
      if (registered(row.name)) throw new Error('still registered after prune')
      return stuck.length === 0
        ? 'unregistered'
        : `unregistered; still locked by this run: ${stuck.join(', ')} (the next clean unlocks it)`
    }
    case 'remove-worktree': {
      if (row?.kind !== 'worktree') throw new Error('remove without a worktree')
      const path = row.name
      // What this step frees. Recorded only once the remove took; a failed
      // remove frees nothing. Before every check, since it can take a while.
      const bytes = measure(path)
      assertNoLiveProcess(path, probe)
      const force = removeIsForced(row.evidence)
      assertSafeToRemove(path, git, a!, force)
      assertNotWorkedOn(at.at(path), row.evidence)
      // Last: a file saved after this check goes with the worktree.
      const stamp = archive.stamps.get(`${step.repo}\0${row.id}`)
      if (
        stamp !== undefined &&
        !stampHolds(
          stamp,
          worktreeStamp(at.at(path), archive.options!, row.risks.includes('discard-changes')),
        )
      ) {
        throw new Refusal(`refused: ${path} changed since it was archived`, {
          code: 'changed-since-archived',
          path,
        })
      }
      at.worktreeRemove(path, { force })
      if (existsSync(path)) throw new Error(`directory still exists: ${path}`)
      if (registered(path)) throw new Error(`still registered: ${path}`)
      step.freedBytes = bytes
      return 'directory gone and unregistered'
    }
    case 'delete-branch': {
      if (row?.kind !== 'branch') throw new Error('delete-branch without a branch')
      const name = row.name
      const holder = at.worktrees().find((w) => w.branch === name)
      if (holder !== undefined) {
        throw new Refusal(`refused: checked out in ${holder.path}`, {
          code: 'checked-out-elsewhere',
          path: holder.path,
        })
      }
      const busyIn = branchesBusy(git, step.repo).get(name)
      if (busyIn !== undefined) {
        throw new Refusal(`refused: an unfinished rebase or bisect in ${busyIn} holds it`, {
          code: 'checked-out-elsewhere',
          path: busyIn,
        })
      }
      // `update-ref -d` on a symbolic branch deletes the branch it points to.
      const target = at.symbolicRef(`refs/heads/${name}`)
      if (target !== null) throw new Error(`refused: ${name} is an alias of ${target}`)
      at.deleteRef(`refs/heads/${name}`, { expected: step.expectedSha! })
      // `update-ref -d` does not remove the `branch.<name>` config section.
      at.configRemoveSection(`branch.${name}`)
      if (at.resolveRef(`refs/heads/${name}`) !== null) throw new Error('ref still resolves')
      return 'ref does not resolve'
    }
    case 'verify-remote': {
      if (row?.kind !== 'remote') throw new Error('verify-remote without a remote branch')
      const ref = `refs/heads/${row.evidence.branch}`
      const tip = remoteTip(row.evidence.remote, ref)
      if (tip === undefined)
        throw new Error(`refused: spared ${ref} is gone from ${row.evidence.remote}`)
      if (tip.sha !== step.expectedSha) {
        throw new Error(`refused: spared ${ref} moved to ${tip.sha}, planned ${step.expectedSha}`)
      }
      return 'tip unchanged; spared'
    }
    case 'delete-remote': {
      if (row?.kind !== 'remote') throw new Error('delete-remote without a remote branch')
      const { remote } = row.evidence
      const ref = `refs/heads/${row.evidence.branch}`
      // A remote need not say that a branch is an alias (git protocol v0 does
      // not), and deleting an alias of the default branch deletes that branch.
      const key = `${step.repo}\0${remote}`
      const main = mains.has(key) ? mains.get(key)! : askRemote(at, remote).main
      // Asked again by the next delete, should the check after this one fail.
      mains.delete(key)
      const report = at.push(remote, `:${ref}`, {
        forceWithLease: { ref, expect: step.expectedSha! },
      })
      const refused = report.refs.find((r) => r.flag === '!')
      if (refused?.flag === '!') {
        // Someone deleted the branch between the re-check and this push, so
        // the lease refuses; a ref the remote no longer lists is done. Drop
        // the tracking ref, as a delete push would have.
        if (remoteTip(remote, ref) === undefined) {
          // Compare-and-swap: a tracking ref that moved since is left alone.
          at.try.deleteRef(`refs/remotes/${remote}/${row.evidence.branch}`, {
            expected: step.expectedSha!,
          })
          return new Gone(`already gone from ${remote}`)
        }
        const why = refused.rawReason === null ? '' : ` (${refused.rawReason})`
        throw new Refusal(
          `${refused.summary}${why}: ${PUSH_REJECTIONS[refused.rejection].message}`,
          { code: 'push-rejected' },
        )
      }
      const after = askRemote(at, remote, ref)
      mains.set(key, after.main)
      if (after.lists) throw new Error(`ls-remote still lists ${ref}`)
      // At the deleted commit, and gone with it: the branch is taken as an alias of it.
      if (main?.sha === step.expectedSha && main.ref !== ref && after.main === null) {
        const { sha } = main
        const restore =
          at.resolveRef(`${sha}^{commit}`) === null
            ? `it was at ${sha}, which this checkout does not have`
            : `restore it with \`${shellJoin(['git', 'push', remote, `${sha}:${main.ref}`])}\``
        throw new Error(
          `the default branch ${main.ref.replace(/^refs\/heads\//, '')} went from ${remote} with it, so ${row.evidence.branch} was most likely an alias of it; ${restore}`,
        )
      }
      return 'ls-remote lists nothing'
    }
  }
}

/** What the steps of one run share. */
interface StepContext {
  git: Git
  probe: ProcessProbe
  removedHere: ReadonlySet<string>
  /** The size of a directory about to be removed, or null when `du` cannot tell. */
  measure: (path: string) => number | null
  /**
   * Worktrees whose lock this run cleared. A failed remove does not put the
   * lock back, since its owner is dead; the receipt says so.
   */
  unlocked: Set<string>
  /** Each archived worktree's stamp, by `<repo>\0<row>`. */
  stamps: Map<string, string>
  /** Each remote's default branch as the last delete there left it, by `<repo>\0<remote>`. */
  mains: Map<string, RemoteMain | null>
  /** Why each failed step failed, by step, when `removeCandidate` asks. */
  reasons?: Map<Step, RemovalReason>
  /** Worktrees whose records a prune keeps, locked for it, by resolved path: `removeCandidate`'s `inRun`. */
  keep?: ReadonlySet<string>
}

/** Run one step and record how it went on the step: its `result`, `verification` and `error`. Never throws. */
function runStep(
  step: Step,
  a: Accepted | null,
  ctx: StepContext,
  archive: { job: ArchiveJob | undefined; options: ArchiveOptions | undefined; now: Date },
): void {
  try {
    const done = execute(
      step,
      a,
      ctx.git,
      ctx.probe,
      ctx.removedHere,
      ctx.keep ?? NONE,
      ctx.measure,
      {
        ...archive,
        stamps: ctx.stamps,
      },
      ctx.mains,
    )
    if (done instanceof Gone) {
      step.verification = done.verification
      step.gone = true
    } else {
      step.verification = done
    }
    step.result = 'ok'
    if (step.action === 'unlock-worktree') ctx.unlocked.add(a!.row.name)
  } catch (err) {
    step.result = 'failed'
    step.error = errorText(err)
    ctx.reasons?.set(step, err instanceof Refusal ? err.reason : { code: 'failed' })
    if (a !== null && step.action !== 'unlock-worktree' && ctx.unlocked.has(a.row.name)) {
      step.error += `; the lock on ${a.row.name} was cleared earlier in this run and is not restored`
    }
  }
}

/**
 * Take the steps `preview` showed: sweeps again, drops a row that moved since
 * the preview, and runs the rest in order, compare-and-swap, verifying each
 * step. A failed step skips only the steps that depend on it, except a failed
 * spared-tip check, which stops the run. Only what the preview showed runs; a
 * row it dropped stays dropped. Each worktree directory it removes is measured
 * with `du` just before, into that step's `freedBytes`.
 *
 * @throws RepoCleanerError (`spared-changed`) when a spared remote branch moved
 *   since the preview, and a plain `Error` when the re-check cannot read a
 *   repository, as {@link check} does. Nothing has been touched.
 */
export function run(preview: Preview, opts: RunOptions = {}): Receipt {
  const now = opts.now ?? (() => new Date())
  const cwd = opts.cwd ?? process.cwd()
  // Only the rows the preview would run, pinned to their repositories. A
  // spared tip check is not a selection; the approval carries it again.
  const shown = uniq(
    preview.steps.flatMap((s) =>
      s.action === 'verify-remote' || s.action === 'archive' ? [] : [{ repo: s.repo, id: s.row }],
    ),
  )
  // The same approval, narrowed to what the preview showed: the rows chosen
  // by name stay picked, every other runnable row it did not show is left
  // alone, and the rest run by the default rule, so a row the preview ran only
  // for its `delete` verdict drops if the re-check now judges it `review`.
  const shownKeys = new Set(shown.map(keyOf))
  const named = new Set([...(preview.approval.select ?? []), ...preview.approval.pick].map(keyOf))
  const unshown = preview.plan.repos.flatMap((r) =>
    r.rows
      .filter(runnable)
      .map((row) => ({ repo: r.root, id: row.id }))
      .filter((s) => !shownKeys.has(keyOf(s))),
  )
  const approval: ResolvedApproval = {
    select: null,
    pick: shown.filter((s) => named.has(keyOf(s))),
    aged: (preview.approval.aged ?? []).filter(
      (a) => shownKeys.has(keyOf(a)) && !named.has(keyOf(a)),
    ),
    spare: preview.approval.spare,
    spareMatched: uniq([...preview.approval.spareMatched, ...unshown]),
    allow: preview.approval.allow.filter(
      (a) => a.row === null || shown.some((p) => same(p, a.row!)),
    ),
  }
  const receipt: Receipt = {
    version: RECEIPT_VERSION,
    plan: opts.source ?? '(memory)',
    status: 'running',
    startedAt: now().toISOString(),
    finishedAt: null,
    dropped: [...preview.dropped],
    steps: [],
    ...(preview.approval.aged?.length ? { pickedByAge: preview.approval.aged } : {}),
  }
  const save = (): void => {
    if (opts.receiptPath !== undefined) writeJsonAtomic(opts.receiptPath, receipt)
  }
  const finish = (status: 'complete' | 'failed'): Receipt => {
    receipt.status = status
    receipt.finishedAt = now().toISOString()
    save()
    return receipt
  }
  if (shown.length === 0) return finish('complete')
  const archive = opts.archive ?? preview.archive
  const planned = planSteps(preview.plan, approval, { ...opts, archive, sweep: undefined })
  opts.onNotes?.(planned.notes)
  const known = new Set(receipt.dropped.map((d) => `${d.repo}\0${d.row}`))
  for (const d of planned.dropped) {
    if (!known.has(`${d.repo}\0${d.row}`)) receipt.dropped.push(d)
  }
  const plannedSteps = planned.steps
  receipt.steps = plannedSteps.map(([s]) => s)

  save()
  opts.onStart?.(receipt.steps)
  const git = gitClient(cwd, opts.git)
  const probe = opts.probe ?? defaultProcessProbe()
  const { removedHere } = planned
  const unlocked = new Set<string>()
  // Steps that failed, or were skipped for one that did, each with the failed
  // step at the root of it.
  const blocked: Array<{ step: Step; a: Accepted | null; root: Step }> = []
  const stamps = new Map<string, string>()
  const measure = (path: string): number | null =>
    sizeOf(path, { du: opts.du, timeoutMs: opts.sizeTimeoutMs })
  const ctx: StepContext = { git, probe, removedHere, measure, unlocked, stamps, mains: new Map() }
  for (const [i, [step, a]] of plannedSteps.entries()) {
    const cause = blocked.find((b) => dependsOn(step, a, b.step, b.a))
    if (cause !== undefined) {
      step.result = 'skipped'
      step.error = `skipped: depends on ${cause.root.action} of ${cause.root.row}, which failed`
      blocked.push({ step, a, root: cause.root })
      opts.onStepDone?.(i, plannedSteps.length, step)
      save()
      continue
    }
    opts.onStep?.(i, plannedSteps.length, step)
    runStep(step, a, ctx, { job: planned.archives.get(step), options: archive, now: now() })
    // Told before the save, so a receipt that cannot be written still
    // leaves the step's outcome on screen.
    opts.onStepDone?.(i, plannedSteps.length, step)
    if (step.result === 'failed') {
      // A failed spared-tip check voids the plan's premise: nothing else runs.
      if (step.action === 'verify-remote') return finish('failed')
      blocked.push({ step, a, root: step })
    }
    save()
  }
  if (blocked.length > 0) return finish('failed')
  return finish('complete')
}

// ── one candidate ──────────────────────────────────────────────────────────

export interface RemoveCandidateOptions extends Runners {
  /** Where git runs from. A worktree the caller stands in is refused. Defaults to the process's cwd. */
  cwd?: string | undefined
  /** The risks granted for this candidate. */
  allow?: readonly Risk[] | undefined
  /** Archive unlanded work to the remote first, as `check` is given it. */
  archive?: ArchiveOptions | undefined
  /**
   * The archive {@link archiveCandidates} made that holds this candidate, in
   * place of `archive`: nothing is pushed, and a candidate with unlanded work
   * that the archive does not hold as it is now is refused.
   */
  archived?: CandidateArchive | undefined
  now?: (() => Date) | undefined
  /** Told after each step, with its `result` set. */
  onStepDone?: ((step: Step) => void) | undefined
  /**
   * The other worktrees of the repository in the caller's run, by path,
   * whether removed already, still to come, or failed. A `git worktree
   * prune` for the candidate keeps their records: each one it would drop is
   * locked for the prune and unlocked after, so each goes only by its own
   * removal. A prune that would drop a worktree not listed is still refused
   * (`prune-drops-others`). A worktree no longer registered completes as gone.
   */
  inRun?: readonly string[] | undefined
}

/**
 * Why {@link removeCandidate} did not complete, as a code a caller can act
 * on, with the facts it rests on. `error` keeps the same reason as text.
 *
 * - `not-runnable`: the row is not one a run deletes (blocked, kept, or with no action).
 * - `caller-inside`: the worktree is the one the caller stands in.
 * - `risks-unreadable`: what it risks could not be read.
 * - `needs-allow`: it carries risks not granted; `missing` names them.
 * - `no-remote`: an archive was asked for and the repository has no remote.
 * - `not-archived`: the archive it was given does not hold it.
 * - `changed-since-archived`: it changed after it was archived.
 * - `archive-failed`: the archive push failed; nothing was deleted.
 * - `lock-no-owner`, `lock-owner-alive`: its lock names no owner, or one still alive.
 * - `process-unknown`, `live-process`: whether a program works in it could not be
 *   told, or one does; `processes` names them.
 * - `unsafe-force`: the remove would now lose what was not allowed, or could, since HEAD of
 *   a submodule has moved; `reasons` says what.
 * - `operation-in-progress`: a rebase, `am`, bisect or the like was begun in the worktree
 *   since it was judged; `operations` names it.
 * - `head-moved`: the detached worktree's HEAD is no longer the commit it was judged at, or
 *   has been elsewhere since; or the worktree was on a branch and its HEAD has moved, or is
 *   detached now.
 * - `prune-drops-others`: its record goes only by `git worktree prune`, which would also
 *   drop the records of `others`, worktrees of the repository whose folders are missing
 *   or have no `.git` (git calls them prunable).
 * - `prune-unreadable`: git's dry run of that prune did not list the worktree, or
 *   printed a line not understood, so what it would drop is not known.
 * - `checked-out-elsewhere`: the branch is checked out in the worktree at `path`, or an
 *   unfinished rebase or bisect there will come back to it.
 * - `push-rejected`: the remote refused the delete push.
 * - `failed`: a git command failed, or what it did could not be confirmed.
 */
export type RemovalReason =
  | { code: 'not-runnable' }
  | { code: 'caller-inside' }
  | { code: 'risks-unreadable' }
  | { code: 'needs-allow'; missing: Risk[] }
  | { code: 'no-remote'; repo: string }
  | { code: 'not-archived' }
  | { code: 'changed-since-archived'; path: string }
  | { code: 'archive-failed' }
  | { code: 'lock-no-owner'; path: string }
  | { code: 'lock-owner-alive'; path: string; pid: number }
  | { code: 'process-unknown'; path: string }
  | {
      code: 'live-process'
      path: string
      /** `args` and `app` as the probe read them: see `ProcessHolder`. */
      processes: Array<{ command: string; pid: number; args?: string; app?: string }>
    }
  | { code: 'unsafe-force'; path: string; reasons: string[] }
  | { code: 'operation-in-progress'; path: string; operations: string[] }
  | { code: 'head-moved'; path: string; expected: string | null; head: string | null }
  | { code: 'prune-drops-others'; others: string[] }
  | { code: 'prune-unreadable'; path: string }
  | { code: 'checked-out-elsewhere'; path: string }
  | { code: 'push-rejected' }
  | { code: 'failed' }

/** Every {@link RemovalReason} code. */
export const REMOVAL_CODES = [
  'not-runnable',
  'caller-inside',
  'risks-unreadable',
  'needs-allow',
  'no-remote',
  'not-archived',
  'changed-since-archived',
  'archive-failed',
  'lock-no-owner',
  'lock-owner-alive',
  'process-unknown',
  'live-process',
  'unsafe-force',
  'operation-in-progress',
  'head-moved',
  'prune-drops-others',
  'prune-unreadable',
  'checked-out-elsewhere',
  'push-rejected',
  'failed',
] as const satisfies ReadonlyArray<RemovalReason['code']>

/** A refusal or failure thrown inside a step, carrying its {@link RemovalReason}. */
class Refusal extends Error {
  override name = 'Refusal'
  readonly reason: RemovalReason
  constructor(message: string, reason: RemovalReason) {
    super(message)
    this.reason = reason
  }
}

/** Why a candidate is refused before any step runs: the text, and its code. */
interface Refused {
  error: string
  reason: RemovalReason
}

/** What taking one candidate did. */
export interface CandidateRemoval {
  /** Every step taken, the failed one last. Empty when the candidate was refused before any. */
  steps: Step[]
  ok: boolean
  /** The archive step failed, so nothing was deleted and a host should stop the whole run. */
  archiveFailed: boolean
  /** Why it did not complete: the failed step's error, or the refusal. Null when `ok`. */
  error: string | null
  /** `error` as a code with its facts. Null when `ok`. */
  reason: RemovalReason | null
}

/** The row a candidate stands for. */
function rowOfCandidate(c: CleanCandidate): Row {
  return makeRow({
    kind: c.kind,
    name: c.path,
    verdict: c.verdict,
    action: c.action,
    why: c.why,
    risks: c.risks,
    blockers: c.blockers,
    evidence: c.evidence,
  } as Parameters<typeof makeRow>[0])
}

/** Judge `candidate` as `removeCandidate` takes it: accepted, or the refusal. */
function acceptCandidate(
  candidate: CleanCandidate,
  opts: RemoveCandidateOptions,
  archive: ArchiveOptions | undefined,
): Accepted | Refused {
  const no = (error: string, reason: RemovalReason): Refused => ({ error, reason })
  const row = rowOfCandidate(candidate)
  if (!runnable(row)) {
    return no(`refused: ${candidate.id} ${candidate.why}`, { code: 'not-runnable' })
  }
  const cwd = opts.cwd ?? process.cwd()
  // Anchored without folding `..`, as the sweep does, so a `..` after a symlink is judged where it really is.
  const absCwd = isAbsolute(cwd) ? cwd : `${process.cwd()}${sep}${cwd}`
  if (row.kind === 'worktree' && nodeGuard.contains(row.name, absCwd)) {
    return no(`refused: ${candidate.id} is the worktree the caller stands in`, {
      code: 'caller-inside',
    })
  }
  const allow = new Set(opts.allow ?? [])
  let judged: ReturnType<typeof judgeRisks>
  try {
    judged = judgeRisks(
      row,
      (risk) => allow.has(risk),
      archive,
      (path) => gitClient(path, opts.git),
    )
  } catch (err) {
    return no(`refused: ${candidate.id}: ${errorText(err)}`, { code: 'risks-unreadable' })
  }
  if (judged.missing.length > 0) {
    return no(`refused: ${candidate.id} needs ${judged.missing.join(', ')}`, {
      code: 'needs-allow',
      missing: [...judged.missing],
    })
  }
  return {
    repo: candidate.repo,
    row,
    discard: judged.discard,
    abandon: judged.abandon,
    discardNamed: allow.has('discard-changes'),
    abandonNamed: allow.has('abandon-unmerged'),
    needs: judged.needs,
  }
}

/** The refusal of an archive for `repo`, which has no remote to push it to. */
export function noRemote(repo: string): string {
  return `archive: ${repo} has no remote to push the archive to`
}

/** The archive of one repository's candidates, as {@link archiveCandidates} pushed it. */
export interface CandidateArchive {
  repo: string
  /** The options it was made with. */
  options: ArchiveOptions
  /** What was pushed; null when the candidates held nothing the remote lacks. */
  record: ArchiveRecord | null
  /** What each archived candidate held: a branch's commit, a worktree's HEAD, files and index. */
  stamps: ReadonlyMap<RowId, string>
  /** Why a candidate was left out of it. */
  refused: ReadonlyMap<RowId, string>
  /** The same, as each one's {@link RemovalReason}. */
  refusedFor?: ReadonlyMap<RowId, RemovalReason> | undefined
}

/**
 * Archive the unlanded work of one repository's `candidates` to its remote, as
 * `run` does: one commit, one push, checked with `ls-remote`. Pass the answer
 * to {@link removeCandidate} as `archived`. A candidate with nothing unlanded
 * is ignored, and one `removeCandidate` would refuse is left out (`refused`),
 * so nothing is pushed that was not granted. Deletes nothing.
 *
 * @throws when the candidates are of several repositories, the repository has
 *   no remote, a worktree cannot be read or held, or the push fails or cannot
 *   be confirmed.
 */
export function archiveCandidates(
  candidates: readonly CleanCandidate[],
  opts: Omit<RemoveCandidateOptions, 'archive' | 'archived' | 'onStepDone'> & {
    archive: ArchiveOptions
  },
): CandidateArchive {
  const first = candidates[0]
  if (first === undefined || candidates.some((c) => c.repo !== first.repo)) {
    throw new Error("archive: takes one repository's candidates")
  }
  const refused = new Map<RowId, string>()
  const refusedFor = new Map<RowId, RemovalReason>()
  const jobs: ArchiveRowJob[] = []
  for (const c of candidates) {
    if (!mayContribute(c)) continue
    const a = acceptCandidate(c, opts, opts.archive)
    if ('error' in a) {
      refused.set(c.id, a.error)
      refusedFor.set(c.id, a.reason)
    } else jobs.push({ id: c.id, row: a.row, discardAllowed: a.discardNamed })
  }
  const made = { repo: first.repo, options: opts.archive, refused, refusedFor }
  if (jobs.length === 0) return { ...made, record: null, stamps: new Map() }
  if (first.remote === null) throw new Error(noRemote(first.repo))
  const pushed = pushArchive(
    gitClient(opts.cwd ?? process.cwd(), opts.git).at(first.repo),
    first.remote,
    first.landedRef,
    jobs,
    opts.archive,
    (opts.now ?? (() => new Date()))(),
  )
  // A branch's stamp is the commit it stood at when the archive was made.
  const stamps = new Map(jobs.map(({ id, row }) => [id, pushed.stamps.get(id) ?? tipOf(row)]))
  return { ...made, record: pushed.record, stamps }
}

/** The commit a branch row stands for; empty for a worktree. */
const tipOf = (row: Row): string => (row.kind === 'worktree' ? '' : row.evidence.sha)

/**
 * Why `archived` does not hold `candidate` as its evidence names it, or null
 * when it does or the candidate holds nothing unlanded. A branch is compared
 * by the commit its candidate names, which `delete-branch` deletes it at; a
 * worktree's files are not read here.
 */
function notArchived(candidate: CleanCandidate, archived: CandidateArchive): Refused | null {
  if (!mayContribute(candidate)) return null
  const left = archived.refused.get(candidate.id)
  if (left !== undefined) {
    // Left out for a reason of its own, such as a risk not granted: that reason.
    return {
      error: left,
      reason: archived.refusedFor?.get(candidate.id) ?? { code: 'not-archived' },
    }
  }
  const stamp = archived.repo === candidate.repo ? archived.stamps.get(candidate.id) : undefined
  if (stamp === undefined) {
    return {
      error: `refused: ${candidate.id} was not archived`,
      reason: { code: 'not-archived' },
    }
  }
  const row = rowOfCandidate(candidate)
  return row.kind === 'worktree' || stamp === tipOf(row)
    ? null
    : {
        error: `refused: ${candidate.path} changed since it was archived`,
        reason: { code: 'changed-since-archived', path: candidate.path },
      }
}

/**
 * Why `candidate` may not be deleted on the strength of `archived`, or null
 * when it may: it holds nothing unlanded, or the archive holds it. A branch is
 * compared by the commit its candidate names; a worktree as it is now.
 */
export function archiveProblem(
  candidate: CleanCandidate,
  archived: CandidateArchive,
  opts: Pick<Runners, 'git'> = {},
): string | null {
  const missing = notArchived(candidate, archived)
  if (missing !== null || !mayContribute(candidate)) return missing?.error ?? null
  const row = rowOfCandidate(candidate)
  if (row.kind !== 'worktree') return null
  let now: string
  try {
    now = worktreeStamp(
      gitClient(row.name, opts.git),
      archived.options,
      row.risks.includes('discard-changes'),
    )
  } catch (err) {
    return `refused: ${candidate.id}: ${errorText(err)}`
  }
  // Its stamp is there: `notArchived` looked.
  return stampHolds(archived.stamps.get(candidate.id)!, now)
    ? null
    : `refused: ${candidate.path} changed since it was archived`
}

/**
 * Delete one candidate as `run` takes one row: the archive first when
 * `archive` is given and the row holds unlanded work (or the check that
 * `archived` holds it), then the live-process, unsafe-force and worked-on
 * checks, the removal and its verification, stopping at the first failure. The caller has
 * already re-checked the candidate; this refuses only what is unsafe now.
 *
 * A worktree whose removal needs `git worktree prune` is refused when the
 * prune would also drop another worktree of its repository that `inRun` does
 * not name, since this sees only the one row.
 *
 * Does not throw for a refused or failed delete: see `CandidateRemoval`.
 */
export function removeCandidate(
  candidate: CleanCandidate,
  opts: RemoveCandidateOptions = {},
): CandidateRemoval {
  const now = opts.now ?? (() => new Date())
  const refused = ({ error, reason }: Refused): CandidateRemoval => ({
    steps: [],
    ok: false,
    archiveFailed: false,
    error,
    reason,
  })
  const archive = opts.archived?.options ?? opts.archive
  const a = acceptCandidate(candidate, opts, archive)
  if ('error' in a) return refused(a)
  const { row } = a
  const steps: Array<[Step, Accepted | null]> = stepsFor(a).map((step) => [step, a])
  const stamps = new Map<string, string>()
  let job: ArchiveJob | undefined
  if (opts.archived !== undefined) {
    // A worktree's files are compared with the archive by its `remove-worktree` step.
    const problem = notArchived(candidate, opts.archived)
    if (problem !== null) return refused(problem)
    const stamp = opts.archived.stamps.get(row.id)
    if (stamp !== undefined) stamps.set(`${a.repo}\0${row.id}`, stamp)
  } else if (archive !== undefined && mayContribute(row)) {
    if (candidate.remote === null) {
      return refused({
        error: noRemote(candidate.repo),
        reason: { code: 'no-remote', repo: candidate.repo },
      })
    }
    const step = pending(
      candidate.repo,
      row.id,
      'archive',
      shellJoin(['git', 'push', candidate.remote, 'refs/heads/archive/<repo>-local-<date>']),
    )
    job = {
      remote: candidate.remote,
      defaultRef: candidate.landedRef,
      jobs: [{ id: row.id, row, discardAllowed: a.discardNamed }],
    }
    steps.unshift([step, null])
  }
  const ctx: StepContext = {
    git: gitClient(opts.cwd ?? process.cwd(), opts.git),
    probe: opts.probe ?? defaultProcessProbe(),
    removedHere: new Set(row.kind === 'worktree' ? [resolve(row.name)] : []),
    keep: new Set((opts.inRun ?? []).map((p) => resolve(p))),
    measure: (path) => sizeOf(path, { du: opts.du }),
    unlocked: new Set(),
    stamps,
    mains: new Map(),
    reasons: new Map(),
  }
  const taken: Step[] = []
  for (const [step, accepted] of steps) {
    taken.push(step)
    runStep(step, accepted, ctx, {
      job: step.action === 'archive' ? job : undefined,
      options: archive,
      now: now(),
    })
    opts.onStepDone?.(step)
    if (step.result === 'failed') {
      const archiveFailed = step.action === 'archive'
      return {
        steps: taken,
        ok: false,
        archiveFailed,
        error: step.error ?? 'failed',
        reason: archiveFailed
          ? { code: 'archive-failed' }
          : (ctx.reasons!.get(step) ?? { code: 'failed' }),
      }
    }
  }
  return { steps: taken, ok: true, archiveFailed: false, error: null, reason: null }
}
