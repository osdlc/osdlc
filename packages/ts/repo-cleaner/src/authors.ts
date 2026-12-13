/**
 * Whose remote branches a sweep shows: one's own (`mine`), and those of the
 * people named (`authors`). Local rows are never filtered, and neither is a
 * remote's default branch. Who a branch belongs to: see {@link isOwned}. A
 * branch whose owner cannot be told is shown, with a note, never hidden.
 */

import type { Git } from '@osdlc/typed-git'

import type { ForgeUser, ProviderStatus } from './providers/types.ts'
import { RepoCleanerError, type PRInfo, type RemoteInfo, type RepoInfo } from './types.ts'

/** Logins and emails, lower-cased, that count as the owner of a branch. */
export interface Owners {
  logins: Set<string>
  emails: Set<string>
}

/**
 * `authors` as logins and emails: a value with an `@` is an email, any other
 * a login. Matched without regard to case.
 *
 * @throws RepoCleanerError (`bad-input`) for an empty value.
 */
export function parseAuthors(authors: readonly string[]): Owners {
  const out: Owners = { logins: new Set(), emails: new Set() }
  for (const raw of authors) {
    const value = raw.trim().toLowerCase()
    if (value === '' || value === '@') {
      throw new RepoCleanerError('bad-input', 'an author is empty: give a login or an email')
    }
    if (value.includes('@')) out.emails.add(value)
    else out.logins.add(value)
  }
  return out
}

/** What {@link ownerJudge} judges by. */
export interface OwnFilter {
  /** Also count the signed-in forge account and `git config user.email` as an owner. */
  mine: boolean
  /** The owners named, from {@link parseAuthors}. */
  authors: Owners
  /** The account the remote's provider is signed in as; null when it cannot say. */
  user: (remote: RemoteInfo) => ForgeUser | null
  /**
   * The sweep's notes already given, by key: a note about a forge account
   * holds for every repository on that host, so it is given once a sweep.
   */
  said: Set<string>
}

/** A remote branch to judge: its name, its tip, and its pull request if it has one. */
export interface Tip {
  name: string
  sha: string
  pr?: PRInfo | undefined
}

/** One repository's owner verdicts, gathered across its remotes. */
export interface OwnerJudge {
  /**
   * Each of `remote`'s tips, by name: true when it is the owners', false when
   * it is someone else's (left out, unclassified), null when that cannot be
   * told (shown, with {@link UNJUDGED} on its row). The default branch is true.
   */
  judge(remote: RemoteInfo, tips: readonly Tip[]): Map<string, boolean | null>
  /** The remote branches left out so far, and the repository's notes on them. */
  result(): { leftOut: number; notes: string[] }
}

/** The most commits one `git log --no-walk` is given. */
const LOG_BATCH = 200

/**
 * A judge of `repo`'s remote branches, asked before they are classified so a
 * branch left out costs no landing check. Reads the signed-in account (with
 * `mine`) once per remote, and the tip commits' emails only when there is an
 * email to match them with: every remote-tracking tip in one `for-each-ref`,
 * and the tips `ls-remote` saw that no tracking ref holds in batches of
 * `git log --no-walk`.
 */
export function ownerJudge(repo: RepoInfo, f: OwnFilter, git: Git): OwnerJudge {
  const at = git.at(repo.root)
  const notes: string[] = []
  let configEmail: string | null | undefined
  let tracked: Map<string, string[]> | undefined
  let leftOut = 0
  let missing = 0
  let unknown = 0

  const ownersOf = (remote: RemoteInfo): Owners => {
    const out: Owners = { logins: new Set(f.authors.logins), emails: new Set(f.authors.emails) }
    if (!f.mine) return out
    if (configEmail === undefined) {
      const read = at.try.configGet('user.email')
      configEmail = read.ok && read.value !== null ? read.value.toLowerCase() : null
    }
    if (configEmail !== null) out.emails.add(configEmail)
    const user = remote.provider?.authenticated === true ? f.user(remote) : null
    if (user !== null) {
      out.logins.add(user.login.toLowerCase())
      for (const email of user.emails) out.emails.add(email)
    } else {
      const [key, note] = noUser(remote.provider)
      if (!f.said.has(key)) {
        f.said.add(key)
        notes.push(note)
      }
    }
    return out
  }

  return {
    judge(remote, tips) {
      const owners = ownersOf(remote)
      const verdicts = new Map<string, boolean | null>()
      const theirs = tips.filter((t) => t.name !== remote.defaultBranch)
      for (const t of tips) if (t.name === remote.defaultBranch) verdicts.set(t.name, true)
      const wanted = new Set(
        owners.emails.size === 0
          ? []
          : theirs.filter((t) => isOwned(t.pr?.author, owners, []) !== true).map((t) => t.sha),
      )
      tracked ??= wanted.size === 0 ? undefined : trackedEmails(at)
      const emails = tipEmails(at, wanted, tracked ?? new Map())
      for (const t of theirs) {
        const owned = isOwned(t.pr?.author, owners, emails.get(t.sha) ?? null)
        verdicts.set(t.name, owned)
        if (owned === false) leftOut += 1
        else if (owned === null && owners.emails.size > 0) missing += 1
        else if (owned === null) unknown += 1
      }
      return verdicts
    },
    result() {
      const out = [...notes]
      if (missing > 0) {
        out.push(
          `${branches(missing)} could not be judged by author: ${missing === 1 ? 'its tip is' : 'their tips are'} not in this clone, so ${missing === 1 ? 'it is' : 'they are'} shown. Fetch the remote to judge ${missing === 1 ? 'it' : 'them'}.`,
        )
      }
      if (unknown > 0) {
        out.push(
          `${branches(unknown)} could not be judged by author: no pull request author to compare and no email to match, so ${unknown === 1 ? 'it is' : 'they are'} shown. Give an email with \`--author\`, or set \`git config user.email\` for \`--mine\`.`,
        )
      }
      return { leftOut, notes: out }
    },
  }
}

/** The note on a row shown because its owner could not be told. */
export const UNJUDGED = 'Not judged by author (see the repository note), so it is shown.'

/**
 * Whether a branch belongs to `owners`: yes when its pull request's `author`
 * is one of their logins, or its tip's author or committer email is one of
 * their emails. No when neither matches and at least one could have: the PR
 * names an author and there are logins, or there are emails and the tip was
 * read. Null when nothing could tell: no PR author or no login, and no email
 * or a tip that is not in the clone (`tipEmails` null).
 */
export function isOwned(
  prAuthor: string | null | undefined,
  owners: Owners,
  tipEmails: readonly string[] | null,
): boolean | null {
  const author = prAuthor?.toLowerCase() ?? ''
  if (author !== '' && owners.logins.has(author)) return true
  if (owners.emails.size > 0) {
    if (tipEmails === null) return null
    if (tipEmails.some((email) => owners.emails.has(email))) return true
    return false
  }
  return author !== '' && owners.logins.size > 0 ? false : null
}

/** Every remote-tracking tip's author and committer emails, by sha. */
function trackedEmails(at: Git): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const listed = at.try.forEachRef('refs/remotes/', {
    format: '%(objectname)%09%(authoremail)%09%(committeremail)',
  })
  for (const line of listed.ok ? listed.value : []) {
    const [sha, ...emails] = line.split('\t')
    if (sha !== undefined && sha !== '') out.set(sha, emails.map(bare))
  }
  return out
}

/**
 * The author and committer emails of each of `shas` that this clone holds,
 * lower-cased: from `tracked` where a tracking ref holds it, else read. A sha
 * missing from the answer is not in the clone.
 */
function tipEmails(
  at: Git,
  shas: ReadonlySet<string>,
  tracked: ReadonlyMap<string, string[]>,
): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const sha of shas) {
    const known = tracked.get(sha)
    if (known !== undefined) out.set(sha, known)
  }
  const rest = [...shas].filter((sha) => !out.has(sha))
  for (let i = 0; i < rest.length; i += LOG_BATCH) {
    // `--ignore-missing`: a tip this clone never fetched is left out, not fatal.
    const read = at.raw([
      'log',
      '--no-walk',
      '--ignore-missing',
      '--format=%H%x09%ae%x09%ce',
      ...rest.slice(i, i + LOG_BATCH),
    ])
    if (read.exitCode !== 0) continue
    for (const line of read.stdout.split('\n')) {
      const [sha, ...emails] = line.split('\t')
      // With every sha missing, `log` falls back to HEAD: keep only the shas asked for.
      if (sha !== undefined && shas.has(sha)) out.set(sha, emails.map(bare))
    }
  }
  return out
}

/** An email as git prints it, without its angle brackets, lower-cased. */
function bare(email: string): string {
  return email.trim().replace(/^<|>$/g, '').toLowerCase()
}

/** `1 remote branch`, `3 remote branches`. */
function branches(n: number): string {
  return `${n} remote ${n === 1 ? 'branch' : 'branches'}`
}

/**
 * Why `--mine` has no forge account for a remote with provider `status`, as a
 * note, and the key it is given once a sweep under.
 */
function noUser(status: ProviderStatus | null): [string, string] {
  if (status === null) {
    return [
      'none',
      '`--mine` has no forge account for a remote with no provider, so its branches count as yours by commit email alone.',
    ]
  }
  const why = !status.available
    ? `\`${status.tool}\` is not installed`
    : !status.authenticated
      ? `\`${status.tool}\` is not signed in`
      : `\`${status.tool}\` did not name the account`
  const host = status.host ?? `${status.tool}'s default host`
  return [
    `${status.name}\0${status.host ?? ''}`,
    `\`--mine\` found no signed-in account on ${host} (${why}), so remote branches there count as yours by commit email alone.`,
  ]
}
