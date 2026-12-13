/**
 * Whose remote branches a sweep shows: one's own (`mine`), and those of the
 * people named (`authors`). Local rows are never filtered, and neither is a
 * remote's default branch. Who a branch belongs to: see {@link isOwned}. A
 * branch whose owner cannot be told is shown, with a note, never hidden.
 */

import type { Git } from '@osdlc/typed-git'

import type { ForgeUser, ProviderStatus } from './providers/types.ts'
import {
  RepoCleanerError,
  type RemoteInfo,
  type RemoteRow,
  type RepoInfo,
  type Row,
} from './types.ts'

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

/** What {@link filterOwn} filters by. */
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

/** {@link filterOwn}'s answer. */
export interface Filtered {
  rows: Row[]
  /** Remote rows left out as someone else's. */
  leftOut: number
  /** For the repository: a forge account `mine` could not read, and the rows shown unjudged. */
  notes: string[]
}

/** The most commits one `git log --no-walk` is given. */
const LOG_BATCH = 200

/**
 * `rows` without the remote branches that are not the owners'. Reads the
 * signed-in account (with `mine`) once per remote, and the tip commits'
 * emails only when there is an email to match them with: every
 * remote-tracking tip in one `for-each-ref`, and the tips `ls-remote` saw
 * that no tracking ref holds in batches of `git log --no-walk`.
 */
export function filterOwn(repo: RepoInfo, rows: readonly Row[], f: OwnFilter, git: Git): Filtered {
  const at = git.at(repo.root)
  const notes: string[] = []
  let configEmail: string | null | undefined
  const owners = new Map<string, Owners>()
  const ownersOf = (remote: RemoteInfo): Owners => {
    const known = owners.get(remote.name)
    if (known !== undefined) return known
    const out: Owners = { logins: new Set(f.authors.logins), emails: new Set(f.authors.emails) }
    if (f.mine) {
      if (configEmail === undefined) {
        const read = at.try.configGet('user.email')
        configEmail = read.ok && read.value !== null ? read.value.toLowerCase() : null
      }
      if (configEmail !== null) out.emails.add(configEmail)
      const user = remote.provider?.authenticated === true ? f.user(remote) : null
      if (user !== null) {
        out.logins.add(user.login.toLowerCase())
        for (const email of user.emails) out.emails.add(email.toLowerCase())
      } else {
        const [key, note] = noUser(remote.provider)
        if (!f.said.has(key)) {
          f.said.add(key)
          notes.push(note)
        }
      }
    }
    owners.set(remote.name, out)
    return out
  }

  // The rows filtered, each with its owners; the tips whose emails are needed.
  const judged: Array<{ row: RemoteRow; owners: Owners }> = []
  const wanted = new Set<string>()
  for (const row of rows) {
    if (row.kind !== 'remote') continue
    const remote = repo.remotes.find((r) => r.name === row.evidence.remote)
    if (remote === undefined || row.evidence.branch === remote.defaultBranch) continue
    const o = ownersOf(remote)
    judged.push({ row, owners: o })
    if (o.emails.size > 0 && isOwned(row, o, []) !== true) wanted.add(row.evidence.sha)
  }
  const tips = tipEmails(at, wanted)

  const verdicts = new Map<RemoteRow, boolean | null>()
  let missing = 0
  let unknown = 0
  for (const { row, owners: o } of judged) {
    const owned = isOwned(row, o, tips.get(row.evidence.sha) ?? null)
    verdicts.set(row, owned)
    if (owned !== null) continue
    if (o.emails.size > 0) missing += 1
    else unknown += 1
  }
  if (missing > 0) {
    notes.push(
      `${branches(missing)} could not be judged by author: ${missing === 1 ? 'its tip is' : 'their tips are'} not in this clone, so ${missing === 1 ? 'it is' : 'they are'} shown. Fetch the remote to judge ${missing === 1 ? 'it' : 'them'}.`,
    )
  }
  if (unknown > 0) {
    notes.push(
      `${branches(unknown)} could not be judged by author: no pull request author to compare and no email to match, so ${unknown === 1 ? 'it is' : 'they are'} shown. Give an email with \`--author\`, or set \`git config user.email\` for \`--mine\`.`,
    )
  }

  let leftOut = 0
  const kept: Row[] = []
  for (const row of rows) {
    const owned = row.kind === 'remote' ? verdicts.get(row) : true
    if (owned === false) {
      leftOut += 1
      continue
    }
    kept.push(owned === null ? { ...row, notes: [...row.notes, UNJUDGED] } : row)
  }
  return { rows: kept, leftOut, notes }
}

/** The note on a row shown because its owner could not be told. */
const UNJUDGED = 'Not judged by author (see the repository note), so it is shown.'

/**
 * Whether `row` belongs to `owners`: yes when its pull request's author is
 * one of their logins, or its tip's author or committer email is one of
 * their emails. No when neither matches and at least one could have: the PR
 * names an author and there are logins, or there are emails and the tip was
 * read. Null when nothing could tell: no PR author or no login, and no email
 * or a tip that is not in the clone (`tipEmails` null).
 */
export function isOwned(
  row: RemoteRow,
  owners: Owners,
  tipEmails: readonly string[] | null,
): boolean | null {
  const author = row.evidence.pr?.author?.toLowerCase() ?? ''
  if (author !== '' && owners.logins.has(author)) return true
  if (owners.emails.size > 0) {
    if (tipEmails === null) return null
    if (tipEmails.some((email) => owners.emails.has(email))) return true
    return false
  }
  return author !== '' && owners.logins.size > 0 ? false : null
}

/**
 * The author and committer emails of each of `shas` that this clone holds,
 * lower-cased. A sha missing from the answer is not in the clone.
 */
function tipEmails(at: Git, shas: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  if (shas.size === 0) return out
  const listed = at.try.forEachRef('refs/remotes/', {
    format: '%(objectname)%09%(authoremail)%09%(committeremail)',
  })
  for (const line of listed.ok ? listed.value : []) {
    const [sha, ...emails] = line.split('\t')
    if (sha !== undefined && shas.has(sha)) out.set(sha, emails.map(bare))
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
