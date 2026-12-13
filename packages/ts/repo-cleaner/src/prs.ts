/**
 * The pull requests of a repository, indexed by head branch, and how a row
 * finds its own.
 *
 * One listing per repository, not one query per branch: a repository with
 * sixty branches would otherwise pay sixty round trips to answer a question
 * one listing covers. Which forge answers is the provider's business; see
 * `providers/`.
 */

import type { Git } from '@osdlc/typed-git'

import type { PrProvider } from './providers/index.ts'
import type { PrListing, ProviderStatus } from './providers/types.ts'
import type { PRInfo } from './types.ts'
import { errorText, plural } from './util.ts'

/** Why open pull requests cannot be ruled out, and the words for it. */
export interface PrsUnchecked {
  kind: 'not-installed' | 'not-signed-in' | 'list-failed' | 'incomplete'
  /** For a sentence: "`gh` is not installed", "`gh pr list` failed". */
  why: string
}

/**
 * Why open pull requests cannot be ruled out for this repository, or null
 * when the provider answered with a whole listing. A missing or signed-out CLI
 * was never asked, a failed listing answered nothing, and an incomplete one
 * left requests out; in each case a remote branch with no known PR may still
 * have an open one. Every sentence about a lookup that did not
 * answer is built from this one answer.
 */
export function prsUnchecked(status: ProviderStatus): PrsUnchecked | null {
  if (!status.available)
    return { kind: 'not-installed', why: `\`${status.tool}\` is not installed` }
  if (!status.authenticated) {
    return { kind: 'not-signed-in', why: `\`${status.tool}\` is not signed in` }
  }
  if (status.listError !== undefined) {
    return { kind: 'list-failed', why: `\`${status.listing}\` failed` }
  }
  if (status.incomplete !== undefined) {
    return { kind: 'incomplete', why: `\`${status.listing}\` did not read every ${status.noun}` }
  }
  return null
}

/** Open outranks merged outranks closed, and a newer PR outranks an older. */
function priority(state: string): number {
  return ({ OPEN: 3, MERGED: 2, CLOSED: 1 } as Record<string, number>)[state] ?? 0
}

/** Whether `a` is the more live of two PRs: by {@link priority}, then the higher number. */
function outranks(a: PRInfo, b: PRInfo): boolean {
  const pa = priority(a.state)
  const pb = priority(b.state)
  return pa > pb || (pa === pb && a.number > b.number)
}

/** A provider's answer for one repository: its pull requests, and why any could be missing. */
export interface PrLookup {
  /** Pull requests keyed by head branch; empty when the lookup failed or was not made. */
  prs: Map<string, PRInfo>
  /**
   * Why the listing failed, in the provider's own words where it gave any;
   * null when it answered, or when it was not asked at all.
   */
  error: string | null
  /** {@link PrListing.incomplete}, passed through; null when the listing is whole. */
  incomplete: string | null
}

/**
 * Every same-repository pull request, keyed by head branch, and why there are
 * none when the listing failed. Fork PRs are dropped by the provider: a fork
 * branch that shares a name proves nothing about ours.
 *
 * A branch can carry several PRs over its life. The one that decides a
 * verdict is the most live: an open PR means keep whatever else happened, and
 * a merged one means the work landed. Ties go to the higher number, so two
 * runs over unchanged state agree.
 *
 * The map is empty when the provider's CLI is missing or unauthenticated, when
 * there is no provider, and when the listing fails. A provider that answers
 * null or throws has failed (a repository the signed-in account cannot see, a
 * forge that is down, output that cannot be read), and `error` says why.
 * Classification then degrades to git evidence, and the sweep notes it rather
 * than losing every row to one listing. A listing that answered but says it
 * left requests out returns the PRs it read, with `incomplete` saying why.
 *
 * @param at The repository's root, and what the probe of one remote's
 *   provider found (a `RepoInfo` gives its default remote's).
 * @param provider The provider to ask. It is asked only when it is the one
 *   `at.provider` names and that probe found it signed in.
 * @param branch Ask only for PRs whose head is exactly this branch; rows
 *   for any other head are dropped here too.
 */
export function lookupPrs(
  at: { root: string; provider: ProviderStatus | null },
  provider: PrProvider,
  branch?: string,
): PrLookup {
  const byHead = new Map<string, PRInfo>()
  const status = at.provider
  if (status === null || status.name !== provider.name || !status.authenticated) {
    return { prs: byHead, error: null, incomplete: null }
  }

  let rows: PRInfo[] | PrListing | null
  try {
    rows = provider.listPrs(at.root, status, branch)
  } catch (err) {
    // A bug in the provider is not a listing that failed: let it fail loudly,
    // as an error on the repository, rather than gate every remote branch.
    if (err instanceof TypeError || err instanceof ReferenceError) throw err
    return { prs: byHead, error: errorText(err), incomplete: null }
  }
  if (rows === null) return { prs: byHead, error: 'the provider gave no reason', incomplete: null }

  const incomplete = Array.isArray(rows) ? null : (rows.incomplete ?? null)
  for (const info of Array.isArray(rows) ? rows : rows.prs) {
    const head = info.headRef
    if (!head) continue
    if (branch !== undefined && head !== branch) continue
    const existing = byHead.get(head)
    if (existing === undefined || outranks(info, existing)) byHead.set(head, info)
  }
  return { prs: byHead, error: null, incomplete }
}

/** How a row's pull request was found: by the branch's own name, its upstream's name, or its tip commit. */
export type PrFoundBy = 'name' | 'upstream' | 'commit'

/** A row's pull request, and how it was found. */
export interface FoundPr {
  pr: PRInfo
  foundBy: PrFoundBy
  /** With `upstream`, the upstream as git names it (`origin/feature/x`). */
  upstream?: string | undefined
  /** With `commit`, the commit asked about. */
  commit?: string | undefined
}

/** The most tip commits of one repository the sweep looks up, one call each. */
export const COMMIT_LOOKUP_LIMIT = 50

/** The most live of `rows`, as {@link lookupPrs} picks one per head; undefined for none. */
function mostLive(rows: readonly PRInfo[]): PRInfo | undefined {
  let best: PRInfo | undefined
  for (const info of rows) if (best === undefined || outranks(info, best)) best = info
  return best
}

/** Finds a local branch's or worktree's pull request; see {@link prFinder}. */
export interface PrFinder {
  /** The PR whose head is local branch `name`, else the one whose head is its upstream's name. */
  byBranch(name: string): FoundPr | undefined
  /**
   * The PR whose commits include `sha`, asked of the provider; undefined when
   * there is none, the provider cannot be asked, the lookup failed, or the
   * repository's lookups ran out.
   */
  byCommit(sha: string): FoundPr | undefined
  /** The same finder, sharing what it read, that never looks up by commit: for rows a sweep does not report. */
  namesOnly(): PrFinder
  /** Sentences for the repository: rows not looked up by commit, and lookups that failed. */
  notes(): string[]
}

/**
 * Finds a local branch's or worktree's pull request: by the branch's name,
 * then by its upstream's name, then by its tip commit.
 *
 * The first two read the listing {@link lookupPrs} made. A branch pushed
 * under another name (`git push origin local:feature/x`) tracks
 * `origin/feature/x`, and its PR's head is `feature/x`. The upstream is read
 * from the branch's config, so it counts after the remote branch is deleted
 * too. Only an upstream on the remote whose PRs were listed counts: a head of
 * the same name elsewhere is another branch. When the listing was narrowed to
 * one branch, an upstream's name is listed on its own.
 *
 * The third asks the provider, one call per commit, so a caller asks it only
 * for a row that nothing else settled, and at most `limit` times per
 * repository; {@link PrFinder.notes} says how many rows were left out, and how
 * many lookups failed. A lookup that fails finds nothing, and the row is
 * judged without it. It is asked only of a provider whose listing answered.
 *
 * Fork PRs are never found, by any of the three: the provider drops them.
 *
 * @param opts.prs The listing, by head branch.
 * @param opts.at, opts.provider Who to ask by commit, and for a head the
 *   listing was not narrowed to. Without them only the listing is read.
 * @param opts.narrowed The one head the listing was narrowed to, if any.
 * @param opts.remote The remote whose PRs were listed.
 * @param opts.git Reads the branches' upstreams, at the repository's root.
 */
export function prFinder(opts: {
  prs: Map<string, PRInfo>
  at?: { root: string; provider: ProviderStatus | null } | undefined
  provider?: PrProvider | undefined
  narrowed?: string | undefined
  remote?: string | null | undefined
  git?: Git | undefined
  limit?: number | undefined
}): PrFinder {
  const { prs, narrowed } = opts
  const at = opts.at ?? null
  const provider = opts.provider ?? null
  const remote = opts.remote ?? null
  const limit = opts.limit ?? COMMIT_LOOKUP_LIMIT
  let upstreams: Map<string, { remote: string; head: string }> | null = null
  // Heads listed one by one, when the listing was narrowed to another branch.
  const heads = new Map<string, PRInfo | undefined>()
  const commits = new Map<string, PRInfo | undefined>()
  let skipped = 0
  let failed = 0
  let failure: string | null = null

  const head = (name: string): PRInfo | undefined => {
    if (narrowed === undefined || name === narrowed) return prs.get(name)
    if (!heads.has(name)) {
      const looked =
        at === null || provider === null ? undefined : lookupPrs(at, provider, name).prs.get(name)
      heads.set(name, looked)
    }
    return heads.get(name)
  }

  const upstream = (name: string): { remote: string; head: string } | null => {
    if (remote === null || opts.git === undefined) return null
    if (upstreams === null) {
      upstreams = new Map()
      // From the branch's config, so an upstream whose remote branch is gone still counts.
      const rows = opts.git.try.forEachRef('refs/heads/', {
        format: '%(refname:short)%09%(upstream:remotename)%09%(upstream:remoteref)',
      })
      for (const line of rows.ok ? rows.value : []) {
        const [branch, from, ref] = line.split('\t')
        if (branch === undefined || from !== remote || !ref?.startsWith('refs/heads/')) continue
        upstreams.set(branch, { remote: from, head: ref.slice('refs/heads/'.length) })
      }
    }
    return upstreams.get(name) ?? null
  }

  const byBranch = (name: string): FoundPr | undefined => {
    if (name === '') return undefined
    const own = head(name)
    if (own !== undefined) return { pr: own, foundBy: 'name' }
    const up = upstream(name)
    if (up === null || up.head === name) return undefined
    const theirs = head(up.head)
    if (theirs === undefined) return undefined
    return { pr: theirs, foundBy: 'upstream', upstream: `${up.remote}/${up.head}` }
  }

  const byCommit = (sha: string): FoundPr | undefined => {
    const status = at?.provider ?? null
    if (at === null || status === null || provider?.prsForCommit === undefined) return undefined
    if (status.name !== provider.name || !status.authenticated || status.listError !== undefined) {
      return undefined
    }
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return undefined
    if (!commits.has(sha)) {
      if (commits.size >= limit) {
        skipped += 1
        return undefined
      }
      let found: PRInfo | undefined
      try {
        const rows = provider.prsForCommit(at.root, status, sha)
        if (rows === null) throw new Error('the provider gave no reason')
        found = mostLive(rows.filter((r) => r.headRef !== ''))
      } catch (err) {
        // A bug in the provider is not a lookup that failed.
        if (err instanceof TypeError || err instanceof ReferenceError) throw err
        failed += 1
        failure ??= errorText(err)
      }
      commits.set(sha, found)
    }
    const pr = commits.get(sha)
    return pr === undefined ? undefined : { pr, foundBy: 'commit', commit: sha }
  }

  const notes = (): string[] => {
    const noun = at?.provider?.noun ?? 'PR'
    const out: string[] = []
    if (skipped > 0) {
      out.push(
        `${plural(skipped, 'row was', 'rows were')} not looked up by tip commit: a repository gets at most ${limit} such lookups, so ${skipped === 1 ? 'its' : 'their'} ${noun}s were looked up by branch name only.`,
      )
    }
    if (failed > 0) {
      out.push(
        `Looking up ${noun}s by tip commit failed for ${plural(failed, 'commit', 'commits')} (${failure ?? 'no reason given'}); those rows are judged without it.`,
      )
    }
    return out
  }

  const finder: PrFinder = {
    byBranch,
    byCommit,
    notes,
    namesOnly: () => ({ ...finder, byCommit: () => undefined }),
  }
  return finder
}

/** One sentence on how a PR found by other than the branch's name was found, for a row's notes; null for `name`. */
export function foundSentence(found: FoundPr | undefined): string | null {
  if (found === undefined) return null
  if (found.foundBy === 'upstream') {
    return `PR #${found.pr.number} was found by the branch's upstream \`${found.upstream ?? ''}\`, not its own name.`
  }
  if (found.foundBy === 'commit') {
    return `PR #${found.pr.number} was found by the tip commit ${found.commit ?? ''}, not a branch name.`
  }
  return null
}
