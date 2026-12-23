/**
 * Where pull request evidence comes from. A provider answers two questions
 * for a repository: can its CLI be asked at all, and which pull (or merge)
 * requests exist. Classification reads {@link PRInfo} and never knows which
 * provider answered.
 */

import type { PRInfo } from '../types.ts'

/** The providers this build knows. */
export const PROVIDER_NAMES = ['github', 'gitlab'] as const

export type ProviderName = (typeof PROVIDER_NAMES)[number]

/** The host each provider serves without being signed in to it by name. */
export const HOME_HOSTS: Record<ProviderName, string> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
}

/** What a caller may ask for: one provider, none, or the one the remote's host suggests. */
export const PROVIDER_CHOICES = ['auto', ...PROVIDER_NAMES, 'none'] as const

export type ProviderChoice = (typeof PROVIDER_CHOICES)[number]

/** The forge a remote points at, read off its URL. */
export interface ForgeTarget {
  /** The host, lower-cased, without a port; null when the remote names none. */
  host: string | null
  /** The full project path, groups included (`group/sub/name`); null when there is none. */
  project: string | null
}

/**
 * The repository `target` names, as one string to compare: `<host>/<project>`,
 * groups kept. Null when it names no project.
 */
export function forgeRepository(target: ForgeTarget): string | null {
  return target.host === null || target.project === null ? null : `${target.host}/${target.project}`
}

/** How a report names a provider's requests and the lookup that lists them. */
export interface ProviderWords {
  /** The CLI the provider runs: `gh`, `glab`. */
  tool: string
  /** What the forge calls one request: `PR`, `merge request`. */
  noun: string
  /** The command that lists them, as a report quotes it: `gh api`, `glab api`. */
  listing: string
}

/** The provider chosen for a repository, and what its probe found. */
export interface ProviderStatus extends ForgeTarget, ProviderWords {
  name: ProviderName
  /** The CLI is installed. */
  available: boolean
  /** The CLI has credentials for `host`. */
  authenticated: boolean
  /**
   * Set by the sweep when the provider was asked and its listing failed: why,
   * in the provider's words. Absent when it answered or was not asked.
   */
  listError?: string | undefined
  /**
   * Why the provider's listing may leave out an open request; set by the
   * sweep. A branch with no known request then needs the same confirmation
   * as after a failed listing.
   */
  incomplete?: string | undefined
  /**
   * True when `auto` chose GitHub for a host other than github.com only because
   * the host is not GitLab's: `gh` may be signed in elsewhere, and may answer
   * for another repository of the same name. Absent otherwise.
   */
  guessed?: boolean | undefined
}

/** A listing that answered, with what it could not read. */
export interface PrListing {
  prs: PRInfo[]
  /** Why requests that could be open are missing from `prs`; absent when none are. */
  incomplete?: string | undefined
}

/** The account a provider's CLI is signed in as, on one host. */
export interface ForgeUser {
  /** The login, as the forge's requests name their author. */
  login: string
  /** The account's email addresses the forge would tell, lower-cased; may be empty. */
  emails: string[]
}

/** One source of pull request evidence. */
export interface PrProvider {
  readonly name: ProviderName
  readonly words: ProviderWords
  /**
   * Whether the CLI is installed and signed in for `target`'s host. A CLI that
   * is there but does not answer in time is installed and not signed in.
   */
  probe(root: string, target: ForgeTarget): { available: boolean; authenticated: boolean }
  /**
   * Whether the CLI is installed and signed in to `host` itself. In a sweep
   * of local rows only, `auto` asks it before it sends a host other than the
   * provider's own ({@link HOME_HOSTS}) to this provider: such a host may be
   * no forge of this kind at all. Without it, {@link probe} for that host
   * answers.
   */
  signedInTo?(root: string, host: string): boolean
  /**
   * The repository's pull requests, fork PRs already dropped, in any order;
   * null, or a throw whose message says why, when the listing failed. A
   * failure is not "no PRs": the caller classifies on git evidence alone and
   * notes the failure on the repository. A listing that answered but cannot
   * rule out an open request returns a {@link PrListing} with `incomplete`.
   *
   * @param branch Narrow the listing to this exact head branch. The caller
   *   checks the head again, so a provider that cannot narrow may list all.
   */
  listPrs(root: string, target: ForgeTarget, branch?: string): PRInfo[] | PrListing | null
  /**
   * The repository's pull requests whose commits include `sha`, fork PRs
   * already dropped, in any order. A commit the forge does not have has none.
   * Null, or a throw whose message says why, when the lookup failed. Optional:
   * without it, rows find their PR by branch name only.
   */
  prsForCommit?(root: string, target: ForgeTarget, sha: string): PRInfo[] | null
  /**
   * The host and project path the forge gives `target`'s repository now,
   * following a rename (`acme/old-name` answers `acme/new-name`); null when
   * it cannot say. The host is the one that answered, which can be another
   * than `target`'s; the sweep takes such an answer only for an SSH alias of
   * it. A provider without it leaves a sweep keying duplicate checkouts by the
   * remote URL.
   */
  canonicalName?(root: string, target: ForgeTarget): ForgeTarget | null
  /**
   * The account the CLI is signed in as on `target`'s host, for `mine`; null
   * when it cannot say. The sweep asks once per host. A provider without it
   * leaves `mine` to the commit emails.
   */
  whoami?(root: string, target: ForgeTarget): ForgeUser | null
}
