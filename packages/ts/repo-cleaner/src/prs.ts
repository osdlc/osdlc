/**
 * The pull requests of a repository, indexed by head branch.
 *
 * One listing per repository, not one query per branch: a repository with
 * sixty branches would otherwise pay sixty round trips to answer a question
 * one listing covers. Which forge answers is the provider's business; see
 * `providers/`.
 */

import type { SshAliasResolver } from '@osdlc/typed-git'

import { resolvedHost, type PrProvider } from './providers/index.ts'
import type { PrListing, ProviderStatus } from './providers/types.ts'
import type { NotAsked, PRInfo, RemoteInfo } from './types.ts'
import { errorText } from './util.ts'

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

/** Open outranks merged outranks closed, and a newer PR outranks an older. */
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
 * @param spelling Applied to each PR's `repository`, so it reads as `landsIn`
 *   does ({@link repositorySpelling}).
 */
export function lookupPrs(
  at: { root: string; provider: ProviderStatus | null },
  provider: PrProvider,
  branch?: string,
  landsIn?: string | null,
  spelling: (name: string) => string = (name) => name,
): PrLookup {
  const byHead = new Map<string, PRInfo>()
  const status = at.provider
  if (status === null || status.name !== provider.name || !status.authenticated) {
    return { prs: byHead, error: null, incomplete: null }
  }

  /** Whether `a` is the PR to keep over `b`, both with one head. */
  const outranks = (a: PRInfo, b: PRInfo): boolean => {
    const byState = priority(a.state) - priority(b.state)
    if (byState !== 0) return byState > 0
    const [aLands, bLands] = [a, b].map(
      (pr) => pr.state === 'MERGED' && sameRepository(pr.repository, landsIn),
    )
    return aLands === bLands ? a.number > b.number : aLands === true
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
  for (const row of Array.isArray(rows) ? rows : rows.prs) {
    const info = row.repository == null ? row : { ...row, repository: spelling(row.repository) }
    const head = info.headRef
    if (!head) continue
    if (branch !== undefined && head !== branch) continue
    const existing = byHead.get(head)
    if (existing === undefined || outranks(info, existing)) byHead.set(head, info)
  }
  return { prs: byHead, error: null, incomplete }
}
