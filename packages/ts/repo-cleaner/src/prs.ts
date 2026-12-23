/**
 * The pull requests of a repository, indexed by head branch, and how a row
 * finds its own.
 *
 * One listing per repository, not one query per branch: a repository with
 * sixty branches would otherwise pay sixty round trips to answer a question
 * one listing covers. Which forge answers is the provider's business; see
 * `providers/`.
 */

import type { Git, SshAliasResolver } from '@osdlc/typed-git'

import { HOME_HOSTS, resolvedHost, type PrProvider } from './providers/index.ts'
import type { ForgeTarget, PrListing, ProviderChoice, ProviderStatus } from './providers/types.ts'
import {
  judgedRemotes,
  type LandedAgainst,
  type NotAsked,
  type PRInfo,
  type RemoteInfo,
  type RepoInfo,
} from './types.ts'
import { errorText, plural } from './util.ts'

/** Why open pull requests cannot be ruled out, and the words for it. */
export interface PrsUnchecked {
  kind: 'not-installed' | 'not-signed-in' | 'list-failed' | 'incomplete'
  /** For a sentence: "`gh` is not installed", "`gh api` failed". */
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
    // `gh auth status` also fails with no network, and says nothing that tells
    // the two apart, so the words do not send anyone to sign in again.
    return {
      kind: 'not-signed-in',
      why: `\`${status.tool}\` is not signed in, or cannot reach ${status.host ?? 'its host'}`,
    }
  }
  if (status.listError !== undefined) {
    return { kind: 'list-failed', why: `\`${status.listing}\` failed` }
  }
  if (status.incomplete !== undefined) {
    return { kind: 'incomplete', why: `\`${status.listing}\` did not read every ${status.noun}` }
  }
  return null
}

/**
/**
 * What a person does about a CLI that is missing or could not sign in, for a
 * sentence: "install `gh`", "check `gh auth status`".
 */
export function prsFix(kind: 'not-installed' | 'not-signed-in', tool: string): string {
  return kind === 'not-installed' ? `install \`${tool}\`` : `check \`${tool} auth status\``
}

/** Why no provider was asked about a host `auto` passed over, for a sentence. */
export function notAskedWhy({ tool, host }: NotAsked): string {
  return `\`${tool}\` is not signed in to ${host}, or cannot reach it`
}

/**
 * Why nobody can say a local branch of `repo` has no open pull request, as a
 * sentence that ends with how to go on; null when the default remote's provider
 * answered with a whole listing. `choice` is the provider the sweep was asked
 * for. A row picked by its age, which no one looked at, does not run on such a
 * doubt unless `confirm-open-pr` is allowed.
 */
export function localPrDoubt(repo: RepoInfo, choice: ProviderChoice): string | null {
  const status = repo.provider
  const doubt = (why: string, fix?: string): string =>
    `pull requests could not be checked (${why}); ${fix === undefined ? '' : `${fix}, or `}pass \`--allow confirm-open-pr\` once you have checked`
  if (status === null) {
    if (choice === 'none') {
      return doubt('the sweep looked none up', 'sweep or plan again without `--provider none`')
    }
    return repo.notAsked === undefined
      ? doubt('no provider serves its default remote')
      : doubt(notAskedWhy(repo.notAsked), prsFix('not-signed-in', repo.notAsked.tool))
  }
  const unchecked = prsUnchecked(status)
  if (unchecked?.kind === 'not-installed' || unchecked?.kind === 'not-signed-in') {
    return doubt(unchecked.why, prsFix(unchecked.kind, status.tool))
  }
  if (unchecked !== null) return doubt(unchecked.why)
  // With remote rows, `auto` asks `gh` about any host that is not GitLab's,
  // signed in there or not, and `gh` may answer with a github.com repository of
  // the same name: no check of this host. Without, it asks only a host it is
  // signed in to.
  if (
    choice === 'auto' &&
    status.name === 'github' &&
    status.host !== HOME_HOSTS.github &&
    judgedRemotes(repo).length > 0
  ) {
    return doubt(
      `\`${status.tool}\` was asked, but ${status.host} may not be a GitHub host`,
      'say it is with `--provider github`',
    )
  }
  return null
}

/** Open outranks merged outranks closed. */
function priority(state: string): number {
  return ({ OPEN: 3, MERGED: 2, CLOSED: 1 } as Record<string, number>)[state] ?? 0
}

/** Whether two `<host>/<project>` names are one repository; false when either is not known. */
export function sameRepository(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  // Both forges ignore case in a project's path.
  return a != null && b != null && a.toLowerCase() === b.toLowerCase()
}

/**
 * How to spell a `<host>/<project>` name so that one repository has one
 * spelling among `remotes`: with an SSH alias (`github-work/acme/app`) as the
 * host it stands for. The alias comes from a remote's URL and is in the names
 * of the pull requests listed for it, but a second remote may name the same
 * host outright. Remotes that agree on the host need no answer from ssh.
 */
export function repositorySpelling(
  remotes: readonly Pick<RemoteInfo, 'repository'>[],
  resolveAlias: SshAliasResolver,
): (name: string) => string {
  const hosts = new Set(
    remotes.flatMap(({ repository }) => (repository == null ? [] : [hostOf(repository)])),
  )
  if (hosts.size < 2) return (name) => name
  return (name) => {
    const host = hostOf(name)
    return `${resolvedHost(host, resolveAlias)}${name.slice(host.length)}`
  }
}

function hostOf(name: string): string {
  return name.slice(0, name.indexOf('/'))
}

/** `provider`, with the repository of each PR it answers with spelled by `spelling`. */
export function spelledBy(provider: PrProvider, spelling: (name: string) => string): PrProvider {
  const spell = (rows: PRInfo[]): PRInfo[] =>
    rows.map((r) => (r.repository == null ? r : { ...r, repository: spelling(r.repository) }))
  return {
    ...provider,
    listPrs(root, target, branch) {
      const answer = provider.listPrs(root, target, branch)
      if (answer === null) return null
      return Array.isArray(answer) ? spell(answer) : { ...answer, prs: spell(answer.prs) }
    },
    ...(provider.prsForCommit === undefined
      ? {}
      : {
          prsForCommit(root: string, target: ForgeTarget, sha: string) {
            const answer = provider.prsForCommit!(root, target, sha)
            return answer === null ? null : spell(answer)
          },
        }),
  }
}

/**
 * Whether `a` is the PR to keep over `b`: by {@link priority}, then the one
 * merged in `landsIn`, then the higher number.
 */
function outranks(a: PRInfo, b: PRInfo, landsIn?: string | null): boolean {
  const byState = priority(a.state) - priority(b.state)
  if (byState !== 0) return byState > 0
  const lands = (pr: PRInfo): boolean =>
    pr.state === 'MERGED' && sameRepository(pr.repository, landsIn)
  return lands(a) === lands(b) ? a.number > b.number : lands(a)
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
 * @param landsIn The repository the rows are judged against, as
 *   {@link PRInfo.repository} names it. Of two merged PRs with one head (a
 *   fork's own, and the one in its parent), the one merged there is kept, since
 *   only it can prove landing.
 */
export function lookupPrs(
  at: { root: string; provider: ProviderStatus | null },
  provider: PrProvider,
  branch?: string,
  landsIn?: string | null,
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
    if (existing === undefined || outranks(info, existing, landsIn)) byHead.set(head, info)
  }
  return { prs: byHead, error: null, incomplete }
}

/** A row's pull request, and how it was found. */
export type FoundPr =
  | { pr: PRInfo; foundBy: 'name' }
  /** `upstream` as git names it: `origin/feature/x`. */
  | { pr: PRInfo; foundBy: 'upstream'; upstream: string }
  | { pr: PRInfo; foundBy: 'commit'; commit: string }

/** The most tip commits of one repository the sweep looks up, one call each. */
export const COMMIT_LOOKUP_LIMIT = 50

/** The most live of `rows`, as {@link lookupPrs} picks one per head; undefined for none. */
function mostLive(rows: readonly PRInfo[]): PRInfo | undefined {
  let best: PRInfo | undefined
  for (const info of rows) if (best === undefined || outranks(info, best)) best = info
  return best
}

/** Whether `pr` proves the tip `sha` landed on `base`: it merged there with `sha` as its head. */
function landedAt(pr: PRInfo, sha: string, base: string | null): boolean {
  return pr.state === 'MERGED' && pr.headOid === sha && pr.baseRef === base
}

/**
 * The PR that decides a row judged against `base`, of those whose commits
 * include its tip `sha`: one merged into `base` whose head is `sha`, which
 * proves the tip landed, whatever else builds on it (an open PR stacked on the
 * branch); else an open one whose head is `sha`, which a PR merged into
 * another base does not hide; else the most live whose head is one of the
 * row's `names`; else the most live.
 */
function pickByCommit(
  rows: readonly PRInfo[],
  sha: string,
  names: readonly string[],
  base: string | null,
): PRInfo | undefined {
  return (
    mostLive(rows.filter((r) => landedAt(r, sha, base))) ??
    mostLive(rows.filter((r) => r.state === 'OPEN' && r.headOid === sha)) ??
    mostLive(rows.filter((r) => names.includes(r.headRef))) ??
    mostLive(rows)
  )
}

/**
 * Whether to ask which PR holds a row's tip `sha`, `found` being the PR its
 * names found: when they found none, and when only the upstream's name found
 * one, with another head. A branch started from another branch and never pushed
 * tracks that one, whose PR is then not its own.
 */
export function asksByCommit(found: FoundPr | undefined, sha: string): boolean {
  return found === undefined || (found.foundBy === 'upstream' && found.pr.headOid !== sha)
}

/** Finds a local branch's or worktree's pull request; see {@link prFinder}. */
export interface PrFinder {
  /**
   * The PR whose head is local branch `name`, else the one whose head is its
   * upstream's name, unless that upstream is a default branch.
   */
  byBranch(name: string): FoundPr | undefined
  /**
   * The PR whose commits include `sha`, asked of the provider, for a row on
   * local branch `branch` (`''` for a detached HEAD); undefined when there is
   * none, the provider cannot be asked, or the repository's lookups ran out
   * or stopped at a failure. With `instead`, the PR the upstream found, only
   * one that fits the row better: merged at `sha` into the base, or open, and
   * then with `sha` as its head where `instead` is open too.
   */
  byCommit(sha: string, branch: string, instead?: FoundPr): FoundPr | undefined
  /** After `byCommit(sha, …)`: one sentence for the row when the provider was not asked, or failed; else null. */
  missed(sha: string): string | null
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
 * the same name elsewhere is another branch. Nor does a default branch, which
 * is where the branch was started, not its own head: a PR from it (`main` into
 * `production`) is not the branch's. When the listing was narrowed to
 * one branch, an upstream's name is listed on its own, and a failure of that
 * listing is a note.
 *
 * The third asks the provider, one call per commit, so a caller asks it only
 * for a row that a PR could settle and nothing else did, and at most `limit`
 * times per repository. The first lookup that fails stops the rest: a rate
 * limit or a network that is down would fail them all. {@link PrFinder.notes}
 * says how many rows were left out, and why.
 *
 * The provider is asked only when its listing answered. Fork PRs are never
 * found, by any of the three: the provider drops them.
 *
 * @param opts.prs The listing, by head branch.
 * @param opts.at The repository's root, and the provider's status from its listing.
 * @param opts.provider The provider to ask by commit, and for a head the
 *   listing was not narrowed to. Without it, only the listing is read.
 * @param opts.narrowed The one head the listing was narrowed to, if any.
 * @param opts.remote The remote whose PRs were listed.
 * @param opts.defaultBranch That remote's default branch.
 * @param opts.against What local rows are judged against. When it is on
 *   another remote, a PR merged here did not merge there, so only the open
 *   ones are found by commit.
 * @param opts.landsIn As {@link lookupPrs}'s `landsIn`, for a head listed on its own.
 * @param opts.git Reads the branches' upstreams, at the repository's root.
 * @param opts.limit The most commits looked up; {@link COMMIT_LOOKUP_LIMIT} by default.
 */
export function prFinder(opts: {
  prs: Map<string, PRInfo>
  at?: { root: string; provider: ProviderStatus | null } | undefined
  provider?: PrProvider | undefined
  narrowed?: string | undefined
  remote: string | null
  defaultBranch: string
  against: LandedAgainst
  landsIn?: string | null | undefined
  git?: Git | undefined
  limit?: number | undefined
}): PrFinder {
  const { prs, narrowed, against } = opts
  const base = against.remote === opts.remote ? against.branch : null
  const at = opts.at ?? null
  const status = at?.provider ?? null
  const limit = opts.limit ?? COMMIT_LOOKUP_LIMIT
  // Asked only when it is the provider whose listing answered: one that failed would fail again.
  const provider =
    opts.provider !== undefined &&
    status !== null &&
    status.name === opts.provider.name &&
    status.authenticated &&
    status.listError === undefined
      ? opts.provider
      : null
  let upstreams: Map<string, { remote: string; head: string }> | null = null
  // Heads listed one by one, when the listing was narrowed to another branch.
  const heads = new Map<string, PRInfo | undefined>()
  const headNotes: string[] = []
  // Each commit's PRs; the pick depends on the row, so all of them.
  const commits = new Map<string, PRInfo[]>()
  let skipped = 0
  let failure: string | null = null

  const head = (name: string): PRInfo | undefined => {
    if (narrowed === undefined || name === narrowed) return prs.get(name)
    if (!heads.has(name)) {
      if (at === null || provider === null) heads.set(name, undefined)
      else {
        const looked = lookupPrs(at, provider, name, opts.landsIn)
        const noun = at.provider?.noun ?? 'PR'
        if (looked.error !== null) {
          headNotes.push(
            `Looking up ${noun}s whose head is \`${name}\` failed (${looked.error}); the branch that tracks it is judged without them.`,
          )
        } else if (looked.incomplete !== null) {
          headNotes.push(
            `The ${noun}s whose head is \`${name}\` were not all read (${looked.incomplete}).`,
          )
        }
        heads.set(name, looked.prs.get(name))
      }
    }
    return heads.get(name)
  }

  const upstream = (name: string): { remote: string; head: string } | null => {
    if (opts.remote === null || opts.git === undefined) return null
    if (upstreams === null) {
      upstreams = new Map()
      const rows = opts.git.try.forEachRef('refs/heads/', {
        format: '%(refname:short)%09%(upstream:remotename)%09%(upstream:remoteref)',
      })
      for (const line of rows.ok ? rows.value : []) {
        const [branch, from, ref] = line.split('\t')
        if (branch === undefined || from !== opts.remote || !ref?.startsWith('refs/heads/')) {
          continue
        }
        const tracked = ref.slice('refs/heads/'.length)
        if (tracked === opts.defaultBranch || tracked === against.branch) continue
        upstreams.set(branch, { remote: from, head: tracked })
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

  const byCommit = (sha: string, branch: string, instead?: FoundPr): FoundPr | undefined => {
    if (at === null || status === null || provider?.prsForCommit === undefined) return undefined
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return undefined
    let rows = commits.get(sha)
    if (rows === undefined) {
      if (failure !== null || commits.size >= limit) {
        skipped += 1
        return undefined
      }
      try {
        const answered = provider.prsForCommit(at.root, status, sha)
        if (answered === null) throw new Error('the provider gave no reason')
        rows = answered.filter((r) => r.headRef !== '')
      } catch (err) {
        // A bug in the provider is not a lookup that failed.
        if (err instanceof TypeError || err instanceof ReferenceError) throw err
        failure = errorText(err)
        skipped += 1
        return undefined
      }
      commits.set(sha, rows)
    }
    const up = branch === '' ? null : upstream(branch)
    const names = branch === '' ? [] : up === null ? [branch] : [branch, up.head]
    const candidates = base === null ? rows.filter((r) => r.state === 'OPEN') : rows
    const pr = pickByCommit(candidates, sha, names, base)
    if (pr === undefined) return undefined
    const better =
      instead === undefined ||
      landedAt(pr, sha, base) ||
      (pr.state === 'OPEN' && (pr.headOid === sha || instead.pr.state !== 'OPEN'))
    return better ? { pr, foundBy: 'commit', commit: sha } : undefined
  }

  const missed = (sha: string): string | null => {
    if (commits.has(sha)) return null
    const noun = status?.noun ?? 'PR'
    if (failure !== null) {
      return `Its tip commit was not looked up for a ${noun}: the lookup failed, as the repository's note says.`
    }
    return commits.size >= limit
      ? `Its tip commit was not looked up for a ${noun}: a repository gets at most ${limit} such lookups.`
      : null
  }

  const notes = (): string[] => {
    const noun = status?.noun ?? 'PR'
    const out = [...headNotes]
    const rest = (n: number): string =>
      `${plural(n, 'row was', 'rows were')} not looked up by tip commit, so ${n === 1 ? 'its' : 'their'} ${noun}s were looked up by branch name only`
    if (failure !== null) {
      out.push(
        `Looking up ${noun}s by tip commit failed (${failure}), so the sweep stopped asking: ${rest(skipped)}.`,
      )
    } else if (skipped > 0) {
      out.push(`${rest(skipped)}: a repository gets at most ${limit} such lookups.`)
    }
    return out
  }

  const finder: PrFinder = {
    byBranch,
    byCommit,
    missed,
    notes,
    namesOnly: () => ({ ...finder, byCommit: () => undefined, missed: () => null }),
  }
  return finder
}

/** One sentence on how a PR found by other than the branch's name was found, for a row's notes; null for `name`. */
export function foundSentence(found: FoundPr | undefined): string | null {
  if (found?.foundBy === 'upstream') {
    return `PR #${found.pr.number} was found by the branch's upstream \`${found.upstream}\`, not its own name.`
  }
  if (found?.foundBy === 'commit') {
    return `PR #${found.pr.number}, whose head branch is \`${found.pr.headRef}\`, was found by the tip commit ${found.commit}, not a branch name.`
  }
  return null
}
