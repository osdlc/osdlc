/**
 * The pull requests of a repository, indexed by head branch.
 *
 * One listing per repository, not one query per branch: a repository with
 * sixty branches would otherwise pay sixty round trips to answer a question
 * one listing covers. Which forge answers is the provider's business; see
 * `providers/`.
 */

import type { PrProvider } from './providers/index.ts'
import type { PrListing, ProviderChoice, ProviderStatus } from './providers/types.ts'
import type { PRInfo } from './types.ts'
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

/**
 * Why nobody can say a local branch has no open pull request, as a sentence
 * that ends with how to go on; null when the default remote's provider
 * (`status`) answered with a whole listing. `choice` is the provider the sweep
 * was asked for. A row picked by its age, which no one looked at, does not run
 * on such a doubt unless `confirm-open-pr` is allowed.
 */
export function localPrDoubt(status: ProviderStatus | null, choice: ProviderChoice): string | null {
  const doubt = (why: string, fix?: string): string =>
    `pull requests could not be checked (${why}); ${fix === undefined ? '' : `${fix}, or `}pass \`--allow confirm-open-pr\` once you have checked`
  if (status === null) {
    return choice === 'none'
      ? doubt(
          'the sweep looked none up',
          'sweep or plan with `--all`, and without `--provider none`',
        )
      : doubt('no provider serves its default remote')
  }
  const unchecked = prsUnchecked(status)
  if (unchecked?.kind === 'not-installed') return doubt(unchecked.why, `install \`${status.tool}\``)
  if (unchecked?.kind === 'not-signed-in')
    return doubt(unchecked.why, `sign in to \`${status.tool}\``)
  if (unchecked !== null) return doubt(unchecked.why)
  // `auto` asks `gh` about any host that is not GitLab's, and `gh` may answer
  // with a github.com repository of the same name: no check of this host.
  if (choice === 'auto' && status.name === 'github' && status.host !== 'github.com') {
    return doubt(
      `\`${status.tool}\` was asked, but ${status.host} may not be a GitHub host`,
      'say it is with `--provider github`',
    )
  }
  return null
}

/** Open outranks merged outranks closed, and a newer PR outranks an older. */
function priority(state: string): number {
  return ({ OPEN: 3, MERGED: 2, CLOSED: 1 } as Record<string, number>)[state] ?? 0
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
    if (existing === undefined) {
      byHead.set(head, info)
      continue
    }
    const prio = priority(info.state)
    const existingPrio = priority(existing.state)
    if (prio > existingPrio || (prio === existingPrio && info.number > existing.number)) {
      byHead.set(head, info)
    }
  }
  return { prs: byHead, error: null, incomplete }
}
