/**
 * Local and remote branches: gather them, then decide what each one is.
 *
 * Three signals settle most branches. A merged pull request whose head commit is
 * the branch tip says the work landed. Ancestry says the same thing without
 * GitHub's help — if the branch tip is reachable from the default branch,
 * every commit on it is already there. Patch equivalence covers rebase merges,
 * cherry-picks and squash merges, where the work is on the default branch
 * under other commit ids. Any one is enough to call a branch spent; none
 * leaves the branch for a person to look at.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { failureOf } from '@osdlc/cli-tool'
import { shellJoin } from '@osdlc/command-seam'
import { forceWithLeaseArg, type Git } from '@osdlc/typed-git'

import { branchesBusy } from './in-progress.ts'
import {
  confirmationNote,
  judgeLanding,
  landingConfirmed,
  landingNotes,
  recordLanding,
  subjectsAllLanded,
  subjectsOf,
  subjectsReason,
  unmatchedSentence,
  type Landing,
} from './landing.ts'
import {
  fullRefOf,
  landedFor,
  refOf,
  makeRow,
  risksFor,
  type BranchEvidence,
  type BranchRow,
  type LandingEvidence,
  type NotAsked,
  type PRInfo,
  type PrEvidence,
  type PrEvidenceGap,
  type RemoteEvidence,
  type RemoteInfo,
  type RemoteRow,
  type RepoInfo,
  type Risk,
  type RowFields,
} from './types.ts'
import { UNJUDGED, type Tip } from './authors.ts'
import {
  asksByCommit,
  foundSentence,
  notAskedWhy,
  prsUnchecked,
  sameRepository,
  type FoundPr,
  type PrFinder,
} from './prs.ts'
import type { ProviderStatus } from './providers/types.ts'
import { errorText, plural } from './util.ts'

/**
 * Six fields in one pass, so a repository costs one `for-each-ref`. The full
 * sha, so it compares with a PR's `headRefOid`. Not `refname:short`: that is
 * `heads/x` for a branch `x` when a tag has the same name.
 */
const LOCAL_FORMAT =
  '%(refname:lstrip=2)%09%(upstream:short)%09%(upstream:track)%09%(committerdate:iso8601-strict)%09%(objectname)%09%(symref)'

/**
 * True when `pr` was merged in the repository rows of `remote` (local rows,
 * without it) are judged against. The listing can be another repository's:
 * with `--against upstream` a fork's rows are listed from the fork, whose
 * `main` is not `upstream`'s. The parent's PRs are in that listing too, and
 * those do count. A repository that cannot be told is not proof.
 */
function mergedWhereJudged(pr: PRInfo, repo: RepoInfo, remote?: RemoteInfo): boolean {
  const against = landedFor(repo, remote).remote
  const judged = repo.remotes.find((r) => r.name === against)?.repository ?? null
  if (judged !== null || pr.repository != null) return sameRepository(pr.repository, judged)
  // A remote whose URL names no repository (a local path, with the provider
  // named): the provider listed the one the checkout is a clone of. That is
  // the remote's only while there is no other remote it could have meant.
  return against === (remote?.name ?? repo.remote) && repo.allRemotes.length <= 1
}

/**
 * True when merged `pr` proves `tip` landed: it was merged in the repository
 * and into the branch the row is judged against, and its head commit is `tip`.
 * PRs from someone else's fork never reach here; the provider drops them. A PR
 * with no reported head counts as `head-moved`.
 */
function prCapturesTip(
  pr: PRInfo,
  tip: string,
  repo: RepoInfo,
  remote?: RemoteInfo,
): true | PrEvidenceGap {
  if (!mergedWhereJudged(pr, repo, remote)) return 'other-repo'
  const against = landedFor(repo, remote)
  if (pr.baseRef !== against.branch) return 'other-base'
  if (pr.headOid === null || pr.headOid !== tip) return 'head-moved'
  return true
}

/**
 * `evidence.pr`, with how it was found, plus `proof` for a merged PR:
 * `exact-head` when it proves `tip` landed, otherwise the gap. Returns whether
 * it counts as landing proof, and the row's note on how it was found (null
 * when by name). `remote` is the remote the row is a branch of; none for a
 * local row.
 */
export function recordPr(
  evidence: LandingEvidence,
  found: FoundPr | undefined,
  tip: string,
  repo: RepoInfo,
  remote?: RemoteInfo,
): { landed: boolean; gap: PrEvidenceGap | null; note: string | null } {
  if (found === undefined) return { landed: false, gap: null, note: null }
  const { pr, foundBy } = found
  const note = foundSentence(found)
  const { headRef: _, ...rest } = pr
  const out: PrEvidence = { ...rest, foundBy }
  evidence.pr = out
  if (pr.state !== 'MERGED') return { landed: false, gap: null, note }
  const verdict = prCapturesTip(pr, tip, repo, remote)
  out.proof = verdict === true ? 'exact-head' : verdict
  return verdict === true
    ? { landed: true, gap: null, note }
    : { landed: false, gap: verdict, note }
}

/** Why a branch has no PR, naming where the sweep looked, or why it could not. */
function noPrSentence(provider: ProviderStatus | null, notAsked?: NotAsked): string {
  if (provider === null) {
    return `No PR lookup (${notAsked === undefined ? 'no provider' : notAskedWhy(notAsked)}).`
  }
  // The provider's own error is in the repository's note, not on every row.
  const unchecked = prsUnchecked(provider)
  if (unchecked !== null) return `No ${provider.noun} lookup (${unchecked.why}).`
  return `No ${provider.noun} found via \`${provider.listing}\`.`
}

/** One sentence on why a merged PR did not count, for a row's notes. */
export function gapSentence(
  pr: PRInfo,
  gap: PrEvidenceGap,
  repo: RepoInfo,
  remote?: RemoteInfo,
): string {
  const against = landedFor(repo, remote)
  if (gap === 'other-repo') {
    const judged = repo.remotes.find((r) => r.name === against.remote)?.repository
    return `PR #${pr.number} merged in ${pr.repository ?? 'a repository that could not be told'}, and this row is judged against \`${refOf(against)}\`${judged == null ? '' : ` in ${judged}`}, so it is not landing proof (other-repo).`
  }
  return gap === 'other-base'
    ? `PR #${pr.number} merged into \`${pr.baseRef}\`, not \`${against.branch}\`, so it is not landing proof (other-base).`
    : `PR #${pr.number} merged at head ${pr.headOid ?? '(unknown)'}, which is not this tip, so it is not landing proof (head-moved).`
}

/**
 * `evidence.merged`: the work is on the default branch, by an exact-head
 * merged PR, by ancestry or by a patch match. Every kind records it this way,
 * so the counts use one definition.
 */
export function mergedFact(e: {
  landed: boolean
  ancestor: boolean
  patchLanded: boolean
}): boolean {
  return e.landed || e.ancestor || e.patchLanded
}

/**
 * What deleting a branch needs: its unlanded commits, and its open PR.
 *
 * @param prUnknown No PR is known for the branch, and open PRs could not be
 *   checked: the provider's CLI is missing or signed out, or its listing
 *   failed. A remote branch is then treated as having an open PR: deleting a
 *   PR's head branch closes the PR, and nothing here can say there is none.
 */
function branchRisks(unmerged: boolean, pr: PRInfo | undefined, prUnknown = false): Risk[] {
  return risksFor({
    'abandon-unmerged': unmerged,
    'confirm-open-pr': pr?.state === 'OPEN' || prUnknown,
  })
}

/** `HEAD` as the branch checked out at `git`'s directory; any other name as given. */
export function resolveBranch(value: string, git: Git): string {
  if (value !== 'HEAD') return value
  const current = git.currentBranch()
  if (current === null) throw new Error(`--branch HEAD: no branch is checked out at ${git.cwd}`)
  return current
}

/** Why a branch checked out in a worktree is kept. */
export const HELD_BY_WORKTREE = 'checked out in a worktree (handle via that worktree)'

/** Why a branch that an unfinished rebase or bisect will come back to is kept. */
export const HELD_BY_OPERATION =
  'held by an unfinished rebase or bisect (finish or abort it in its worktree)'

/**
 * Delete local branch `name` only while it still points at `sha` (the full
 * sha). Same caveats as `deleteRef` in `@osdlc/typed-git`. A sweep proposes a
 * branch checked out in a worktree only alongside that worktree's removal,
 * which must run first.
 */
export function localDeleteCommand(name: string, sha: string): string {
  return shellJoin(['git', 'update-ref', '-d', `refs/heads/${name}`, sha])
}

/** Delete `remote`'s branch `name` only while it still points at `sha`. */
export function remoteDeleteCommand(remote: string, name: string, sha: string): string {
  return shellJoin([
    'git',
    'push',
    forceWithLeaseArg({ ref: `refs/heads/${name}`, expect: sha }),
    remote,
    `:refs/heads/${name}`,
  ])
}

// ── local branches ─────────────────────────────────────────────────────────

/**
 * When branch `name` was last made or moved: the newest time in its own
 * reflog, or null when it has none. Read from the file, since typed-git's
 * `reflog` gives no times. A repository with reftable refs has no such file, so
 * there git is asked, at one call a branch. A line that cannot be read is passed
 * over. A time after `now`, or a reflog that is there and cannot be read, counts
 * as now, so neither makes a branch look older than it may be.
 */
function lastUsedOf(at: Git, commonDir: string | null, name: string, now: number): string | null {
  if (commonDir === null) return null
  let log: string
  // `<old> <new> <name> <<email>> <seconds> <zone>\t<message>`
  let entry = /^[^\t\n]*> ([0-9]+) [+-][0-9]{4}(?:\t|$)/gm
  if (existsSync(join(commonDir, 'reftable'))) {
    const read = at.raw(['log', '-g', '--date=unix', '--format=%gd', `refs/heads/${name}`, '--'])
    if (read.exitCode !== 0) return new Date(now).toISOString()
    log = read.stdout
    entry = /@\{([0-9]+)\}$/gm
  } else {
    try {
      log = readFileSync(join(commonDir, 'logs', 'refs', 'heads', name), 'utf-8')
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : new Date(now).toISOString()
    }
  }
  const times = [...log.matchAll(entry)].map((m) => Math.min(Number(m[1]) * 1000, now))
  if (times.length === 0) return null
  return new Date(times.reduce((a, b) => Math.max(a, b))).toISOString()
}

export function gatherLocalBranches(
  repo: RepoInfo,
  prs: PrFinder,
  worktreeBranches: ReadonlySet<string>,
  git: Git,
  only?: string,
  tick?: (done: number, total: number) => void,
): BranchRow[] {
  const commonDir = git.at(repo.root).soft.gitCommonDir()
  const now = Date.now()
  const rows = git.at(repo.root).forEachRef('refs/heads/', { format: LOCAL_FORMAT })
  const busy = branchesBusy(git, repo.root)
  const aliases = aliasReasons(
    rows.map((line) => {
      const parts = line.split('\t')
      return { name: parts[0]!, symref: parts[5] ?? '' }
    }),
  )
  const items: BranchRow[] = []
  for (const [i, line] of rows.entries()) {
    tick?.(i, rows.length)
    const parts = line.split('\t')
    if (parts.length !== 6) continue
    const [name, upstream, track, lastCommit, sha] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    if (only !== undefined && name !== only) continue
    items.push(
      classifyLocalBranch({
        name,
        upstream,
        track,
        lastCommit,
        lastUsed: lastUsedOf(git.at(repo.root), commonDir, name, now),
        sha,
        repo,
        prs,
        worktreeBranches,
        busy,
        aliased: aliases.get(name) ?? null,
        git,
      }),
    )
  }
  return items
}

/**
 * Why each branch that is a symbolic ref, or that one points to, is kept: git
 * deletes the target of a symbolic branch, not the alias, and a deleted target
 * leaves the alias broken. A symbolic ref's `symref` is the ref it ends at.
 */
function aliasReasons(
  refs: ReadonlyArray<{ name: string; symref: string }>,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  for (const { name, symref } of refs) {
    if (symref !== '') out.set(symref.replace(/^refs\/heads\//, ''), `${name} is an alias of it`)
  }
  for (const { name, symref } of refs) {
    if (symref !== '') out.set(name, `an alias of ${symref}`)
  }
  return out
}

function classifyLocalBranch(opts: {
  name: string
  upstream: string
  track: string
  lastCommit: string
  lastUsed: string | null
  sha: string
  repo: RepoInfo
  prs: PrFinder
  worktreeBranches: ReadonlySet<string>
  busy: ReadonlyMap<string, string>
  /** Why it is kept, from {@link aliasReasons}; null for an ordinary branch. */
  aliased: string | null
  git: Git
}): BranchRow {
  const { name, upstream, track, lastCommit, sha, repo, prs, worktreeBranches, busy, git } = opts
  let found = prs.byBranch(name)
  /** How the PR was found, when not by name, and why it was not asked by commit: notes whatever the verdict. */
  let lookupNotes: string[] = []
  const evidence: BranchEvidence = {
    branch: name,
    upstream: upstream || null,
    track: track || null,
    lastCommit,
    ...(opts.lastUsed === null ? {} : { lastUsed: opts.lastUsed }),
    sha,
  }
  const row = (r: RowFields<BranchRow>): BranchRow =>
    makeRow<BranchRow>({
      kind: 'branch',
      name,
      evidence,
      ...r,
      notes: [...(r.notes ?? []), ...lookupNotes],
    })
  const pinned = (why: string): BranchRow => row({ verdict: 'keep', action: null, why })

  if (name === repo.mainBranch) return pinned('default branch')
  if (opts.aliased !== null) return pinned(opts.aliased)
  const against = landedFor(repo)
  const compareRef = refOf(against)
  const landedRef = fullRefOf(against)
  const onto = { root: repo.root, ref: landedRef }
  const held =
    name === repo.currentBranch
      ? 'current HEAD'
      : worktreeBranches.has(name)
        ? HELD_BY_WORKTREE
        : busy.has(name)
          ? HELD_BY_OPERATION
          : null
  if (held !== null) {
    // Never deletable here, but still counted as merged or not: by ancestry or
    // an exact-head merged PR, without the patch checks a deletable row gets.
    // `soft`: a missing default ref reads as not merged.
    const recorded = recordPr(evidence, found, sha, repo)
    if (recorded.note !== null) lookupNotes = [recorded.note]
    evidence.landedAgainst = compareRef
    evidence.merged = mergedFact({
      landed: recorded.landed,
      ancestor: git.at(repo.root).soft.isAncestor(sha, landedRef),
      patchLanded: false,
    })
    return pinned(held)
  }

  // Work merged only into an unpushed local default has not landed. A missing
  // remote-tracking ref exits 128: ancestry unknown (null).
  evidence.landedAgainst = compareRef
  const ancestry = git.at(repo.root).try.isAncestor(sha, landedRef)
  const ancestor = ancestry.ok ? ancestry.value : null
  evidence.ancestorOfRemoteMain = ancestor
  const isAncestor = ancestor === true

  let { landed, gap, note } = recordPr(evidence, found, sha, repo)
  // Rebase merges, cherry-picks and squash merges leave the tip off the default
  // branch; the patches say whether the work is there anyway.
  const first: Landing | null =
    landed || isAncestor ? null : judgeLanding(onto, sha, found?.pr, gap, git)
  // Nothing settled it, unless an open PR of its upstream's name: ask which PR
  // holds its tip. That PR's head is the tip or comes after it, so the patch
  // check, which trusts only a merged head before the tip, stands as it is.
  let missed: string | null = null
  if (first !== null && first.check === null && asksByCommit(found, sha)) {
    const holder = prs.byCommit(sha, name, found)
    missed = prs.missed(sha)
    if (holder !== undefined) {
      found = holder
      ;({ landed, gap, note } = recordPr(evidence, found, sha, repo))
    }
  }
  const patch = landed ? null : first
  lookupNotes = [note, missed].filter((n) => n !== null)
  const pr = found?.pr
  if (patch !== null) recordLanding(evidence, patch)
  const patchLanded = patch !== null && patch.check !== null
  const subjects = subjectsOf(patch)
  const unmerged = !landed && !isAncestor && !landingConfirmed(patch)
  evidence.merged = mergedFact({ landed, ancestor: isAncestor, patchLanded })
  if (!landed && !isAncestor) {
    // Against the ref the row is judged against, not a local default branch
    // that may be stale or absent. Null ancestry: `compareRef` is missing.
    let count = ancestor === null ? null : uniqueCommitsAgainst(git, repo.root, landedRef, sha)
    // Without it, the local default branch still says roughly how much work
    // a delete drops. The full ref, so nothing else of that name stands in.
    if (count === null && against.remote !== null) {
      count = uniqueCommitsAgainst(git, repo.root, `refs/heads/${repo.mainBranch}`, sha)
      if (count !== null) evidence.uniqueCommitsAgainst = repo.mainBranch
    }
    evidence.uniqueCommits = count
  }
  const risks = branchRisks(unmerged, pr)
  const commands = [localDeleteCommand(name, sha)]
  const deletes = (why: string): BranchRow =>
    row({ verdict: 'delete', action: 'delete', why, commands, risks })

  if (pr && landed) return deletes(`PR #${pr.number} merged`)
  if (isAncestor) return deletes(`fully merged into ${compareRef}`)
  if (patchLanded) {
    return deletes(
      `patch-equivalent to commits on ${compareRef} (${patch.check}); ${confirmationNote(patch)}`,
    )
  }
  if (pr && pr.state === 'OPEN') {
    return row({ verdict: 'keep', action: 'delete', why: `open PR #${pr.number}`, commands, risks })
  }
  if (subjectsAllLanded(subjects)) return deletes(subjectsReason(subjects, compareRef))

  const lead =
    ancestor === null
      ? `Remote default branch \`${compareRef}\` was not found, so ancestry is unknown.`
      : `Branch \`${name}\` is not an ancestor of \`${compareRef}\`.`
  const notes = [lead]
  if (evidence.uniqueCommitsAgainst !== undefined) {
    notes.push(
      `Counted ${plural(evidence.uniqueCommits ?? 0, 'commit', 'commits')} not on the local \`${evidence.uniqueCommitsAgainst}\` instead, which may be behind or ahead of \`${compareRef}\`.`,
    )
  }
  notes.push(upstream ? `Tracks \`${upstream}\` (${track || 'in sync'}).` : 'Has no upstream.')
  if (pr) notes.push(`Associated PR #${pr.number} is ${pr.state} (${pr.url}).`)
  else if (missed === null) notes.push(noPrSentence(repo.provider, repo.notAsked))
  if (pr && gap) notes.push(gapSentence(pr, gap, repo))
  notes.push(...landingNotes(patch, compareRef))
  notes.push(`Last commit: ${lastCommit} (${sha}).`)
  return row({
    verdict: 'review',
    action: 'delete',
    why: 'mixed or absent signals',
    commands,
    notes,
    risks,
  })
}

/** The commits on `sha` that `ref` lacks; null when either is missing from the clone. */
function uniqueCommitsAgainst(git: Git, root: string, ref: string, sha: string): number | null {
  const counted = git.at(root).try.aheadBehind(ref, sha)
  return counted.ok ? counted.value.ahead : null
}

// ── remote branches ────────────────────────────────────────────────────────

/** Remote branch rows, and the repository note when their tips had to come from disk. */
export interface RemoteBranches {
  rows: RemoteRow[]
  /**
   * Why the tips are not the remote's own: a live listing failed and they
   * came from disk, or offline there were none on disk. Null otherwise.
   */
  note: string | null
}

/**
 * Remote branches, judged. With `live` the tips are the remote's own, read
 * with `ls-remote`, which also sees branches a narrowed fetch refspec leaves
 * out: after a fetch, and in `clean`'s re-check, which must see the remote as
 * it is before deleting on it. Without it, as `--offline` asks of the report
 * and `plan`, they are the remote-tracking refs on disk
 * (`refs/remotes/<remote>/`), and the remote is not contacted.
 *
 * A live listing that fails is not "the remote has no branches" and not a
 * reason to lose the repository's other rows: the tips come from disk
 * instead, and each row and the returned note say so. With `strict` (`clean`'s
 * re-check when nothing was fetched) the refs on disk are what the re-check
 * is there to replace, so a failed listing throws instead.
 */
export function gatherRemoteBranches(
  repo: RepoInfo,
  remoteInfo: RemoteInfo,
  prs: Map<string, PRInfo>,
  localBranchNames: ReadonlySet<string>,
  git: Git,
  opts: {
    live: boolean
    strict?: boolean | undefined
    only?: string | undefined
    /** How long the `ls-remote` may take, in ms. */
    timeoutMs?: number | undefined
    tick?: ((done: number, total: number) => void) | undefined
    /**
     * Whose branches to keep, asked before any is classified: a tip it
     * answers false for is left out, and one it answers null for is kept
     * with {@link UNJUDGED} on its row. See `ownerJudge` in authors.ts.
     */
    owned?: ((tips: readonly Tip[]) => ReadonlyMap<string, boolean | null>) | undefined
  },
): RemoteBranches {
  const remote = remoteInfo.name
  const { only, tick } = opts
  let tips: Array<{ name: string; sha: string }> | null = null
  let aliases: ReadonlyMap<string, string> = new Map()
  let note: string | null = null
  if (opts.live) {
    // Every branch, also for `only`: an alias of it is a branch of another name.
    try {
      const heads = remoteHeads(git.at(repo.root), remote, opts.timeoutMs)
      tips = heads.map(({ name, sha }) => ({ name, sha }))
      aliases = aliasReasons(heads)
    } catch (err) {
      const failure = failureOf(err)
      if (failure === null) throw err
      const failed = `\`git ls-remote ${remote}\` failed (${errorText(failure)})`
      if (opts.strict === true) {
        throw new Error(
          `${failed}; clean deletes on a remote only after asking it, so nothing was run`,
        )
      }
      note = `${failed}; remote branches are read from the remote-tracking refs on disk.`
    }
  }
  if (tips === null) {
    tips = trackingTips(repo, remote, git, only)
    // A fetched remote has at least its default branch on disk; none at all
    // means it was never fetched, or its refs live somewhere else.
    if (!opts.live && tips.length === 0 && only === undefined) {
      note = `No remote-tracking refs for \`${remote}\` on disk, so no remote branches to judge; fetch it once, or drop \`--offline\`.`
    }
  }

  const owned = opts.owned?.(
    tips
      .filter(({ name }) => only === undefined || name === only)
      .map(({ name, sha }) => ({ name, sha, pr: prs.get(name) })),
  )
  const items: RemoteRow[] = []
  for (const [i, { name, sha }] of tips.entries()) {
    tick?.(i, tips.length)
    if (only !== undefined && name !== only) continue
    if (owned?.get(name) === false) continue
    const row = classifyRemoteBranch({
      name,
      sha,
      repo,
      remote: remoteInfo,
      prs,
      localBranchNames,
      aliased: aliases.get(name) ?? null,
      git,
    })
    if (note !== null) {
      row.notes.push(
        `Tip read from \`refs/remotes/${remote}/${name}\` on disk: \`git ls-remote\` failed.`,
      )
    }
    if (owned?.get(name) === null) row.notes.push(UNJUDGED)
    items.push(row)
  }
  return { rows: items, note }
}

/**
 * `remote`'s branches, asked of the remote. A server that tells which of them
 * are symbolic says so on a line before the branch's own:
 * `ref: refs/heads/main<TAB>refs/heads/master`.
 *
 * @throws git's classified failure when the remote cannot be listed.
 */
function remoteHeads(
  git: Git,
  remote: string,
  timeoutMs: number | undefined,
): Array<{ name: string; sha: string; symref: string }> {
  const { stdout } = git.rawChecked(['ls-remote', '--symref', '--heads', '--', remote], {
    timeoutMs,
  })
  const symrefs = new Map<string, string>()
  const out: Array<{ name: string; sha: string; symref: string }> = []
  for (const line of stdout.split('\n')) {
    const [value = '', ref = ''] = line.split('\t')
    if (!ref.startsWith('refs/heads/')) continue
    if (value.startsWith('ref: ')) symrefs.set(ref, value.slice('ref: '.length))
    else {
      out.push({
        name: ref.slice('refs/heads/'.length),
        sha: value,
        symref: symrefs.get(ref) ?? '',
      })
    }
  }
  return out
}

/**
 * `remote`'s branches as its remote-tracking refs on disk record them, under
 * the default `refs/remotes/<remote>/` layout. The symbolic `HEAD` is not a
 * branch.
 */
function trackingTips(
  repo: RepoInfo,
  remote: string,
  git: Git,
  only: string | undefined,
): Array<{ name: string; sha: string }> {
  const prefix = `refs/remotes/${remote}/`
  const at = git.at(repo.root)
  // Git allows `/` in a remote's name: `origin/mirror`'s refs sit under
  // `refs/remotes/origin/` too, and are not `origin`'s branches.
  const nested = repo.allRemotes
    .filter((r) => r.startsWith(`${remote}/`))
    .map((r) => `refs/remotes/${r}/`)
  return at.refs(only === undefined ? prefix : `${prefix}${only}`).flatMap(({ sha, ref }) => {
    if (nested.some((p) => ref.startsWith(p))) return []
    const name = ref.slice(prefix.length)
    return name === 'HEAD' ? [] : [{ name, sha }]
  })
}

function classifyRemoteBranch(opts: {
  name: string
  sha: string
  repo: RepoInfo
  remote: RemoteInfo
  prs: Map<string, PRInfo>
  localBranchNames: ReadonlySet<string>
  /** Why it is kept, from {@link aliasReasons}; null for an ordinary branch. */
  aliased: string | null
  git: Git
}): RemoteRow {
  const { name: branch, sha, repo, prs, localBranchNames, git } = opts
  const remote = opts.remote.name
  const name = `${remote}/${branch}`
  const evidence: RemoteEvidence = {
    branch,
    remote,
    sha,
    hasLocal: localBranchNames.has(branch),
  }
  const row = (r: RowFields<RemoteRow>): RemoteRow =>
    makeRow<RemoteRow>({ kind: 'remote', name, evidence, ...r })

  if (branch === opts.remote.defaultBranch) {
    return row({ verdict: 'keep', action: null, why: 'default branch' })
  }
  if (opts.aliased !== null) return row({ verdict: 'keep', action: null, why: opts.aliased })

  const against = landedFor(repo, opts.remote)
  const remoteMain = refOf(against)
  const landedRef = fullRefOf(against)
  evidence.landedAgainst = remoteMain
  // `soft`: `sha` may come from `ls-remote`, so the clone may never have
  // fetched it, and `remoteMain` may not exist either. Both exit 128; this row
  // renders "cannot tell" as false.
  const isAncestor = git.at(repo.root).soft.isAncestor(sha, landedRef)
  evidence.ancestorOfRemoteMain = isAncestor

  const pr = prs.get(branch)
  const { landed, gap } = recordPr(
    evidence,
    pr === undefined ? undefined : { pr, foundBy: 'name' },
    sha,
    repo,
    opts.remote,
  )
  // A `sha` from `ls-remote` may not be in this clone; the check then finds
  // nothing and the branch stays unlanded. A subject match does not change this
  // row's verdict, so the files behind one are not read.
  const patch: Landing | null =
    landed || isAncestor
      ? null
      : judgeLanding({ root: repo.root, ref: landedRef }, sha, pr, gap, git, {
          subjectContent: false,
        })
  if (patch !== null) recordLanding(evidence, patch)
  const patchLanded = patch !== null && patch.check !== null
  const unmerged = !landed && !isAncestor && !landingConfirmed(patch)
  evidence.merged = mergedFact({ landed, ancestor: isAncestor, patchLanded })
  if (!landed && !isAncestor) {
    // Unknown (null) when the clone lacks `sha` or `remoteMain`, as above.
    evidence.uniqueCommits = uniqueCommitsAgainst(git, repo.root, landedRef, sha)
  }
  const status = opts.remote.provider
  // `--provider none` is a choice that this remote has no forge; anything else
  // that left PRs unchecked means one could be open. A merged or closed PR
  // does not rule out an open one the listing missed, so only an open PR ends the doubt.
  const unchecked = status === null || pr?.state === 'OPEN' ? null : prsUnchecked(status)
  const unknownPr =
    status === null || unchecked === null
      ? null
      : `Whether it has an open ${status.noun} is unknown (${unchecked.why}), so deleting it needs confirm-open-pr.`
  const risks = branchRisks(unmerged, pr, unknownPr !== null)
  const commands = [remoteDeleteCommand(remote, branch, sha)]
  const deletes = (why: string): RemoteRow =>
    row({
      verdict: 'delete',
      action: 'delete',
      why,
      commands,
      risks,
      notes: unknownPr === null ? [] : [unknownPr],
    })

  if (pr && landed) return deletes(`PR #${pr.number} merged (auto-delete didn't fire)`)
  if (isAncestor) return deletes(`fully merged into ${remoteMain}`)
  if (patchLanded) {
    return deletes(
      `patch-equivalent to commits on ${remoteMain} (${patch.check}); ${confirmationNote(patch)}`,
    )
  }
  if (pr && pr.state === 'OPEN') {
    return row({ verdict: 'keep', action: 'delete', why: `open PR #${pr.number}`, commands, risks })
  }

  const notes = [`Remote branch \`${name}\` is not an ancestor of \`${remoteMain}\`.`]
  notes.push(
    pr ? `Associated PR #${pr.number} is ${pr.state}.` : (unknownPr ?? noPrSentence(status)),
  )
  if (pr && gap) notes.push(gapSentence(pr, gap, repo, opts.remote))
  const unmatched = patch === null ? null : unmatchedSentence(patch, remoteMain)
  if (unmatched !== null) notes.push(unmatched)
  notes.push('Decide whether to push more work, delete, or leave it as long-lived.')
  return row({
    verdict: 'review',
    action: 'delete',
    why: 'mixed or absent signals',
    commands,
    notes,
    risks,
  })
}
