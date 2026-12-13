/**
 * Whose remote branches a sweep shows: one's own (`mine`), and those of the
 * people named (`authors`). Local rows are never filtered, and neither is a
 * remote's default branch.
 *
 * A branch belongs to someone when its pull request was opened by their
 * login. With no pull request, or no login to compare its author with, it
 * belongs to whoever authored or committed its tip, by email.
 */

import type { Git } from '@osdlc/typed-git'

import type { ForgeUser } from './providers/types.ts'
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
}

/** {@link filterOwn}'s answer: the rows kept, how many it left out, and what it judged without. */
export interface Filtered {
  rows: Row[]
  /** Remote rows left out as someone else's. */
  leftOut: number
  notes: string[]
}

/**
 * `rows` without the remote branches that are not the owners'. Reads the
 * signed-in account (with `mine`) once per remote, and the tip commits'
 * emails only for rows a login does not decide.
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
        notes.push(`${noUser(remote)}, so its branches count as yours by commit email alone.`)
      }
    }
    owners.set(remote.name, out)
    return out
  }

  let tips: Map<string, string[]> | null = null
  const tipEmails = (sha: string): string[] => {
    // Every remote-tracking tip in one read; a tip `ls-remote` saw that is not
    // on a tracking ref is read on its own.
    if (tips === null) {
      tips = new Map()
      const listed = at.try.forEachRef('refs/remotes/', {
        format: '%(objectname)%09%(authoremail)%09%(committeremail)',
      })
      for (const line of listed.ok ? listed.value : []) {
        const [tip, ...emails] = line.split('\t')
        if (tip !== undefined) tips.set(tip, emails.map(bare))
      }
    }
    let emails = tips.get(sha)
    if (emails === undefined) {
      const read = at.try.log({ rev: sha, maxCount: 1, format: '%ae%x09%ce' })
      emails = read.ok ? read.value.trim().split('\t').map(bare) : []
      tips.set(sha, emails)
    }
    return emails
  }

  let leftOut = 0
  const kept = rows.filter((row) => {
    if (row.kind !== 'remote') return true
    const remote = repo.remotes.find((r) => r.name === row.evidence.remote)
    if (remote === undefined || row.evidence.branch === remote.defaultBranch) return true
    if (isOwned(row, ownersOf(remote), tipEmails)) return true
    leftOut += 1
    return false
  })
  return { rows: kept, leftOut, notes }
}

/**
 * Whether `row` belongs to `owners`: by its pull request's author when there
 * is a login to compare it with, otherwise by its tip's author or committer email.
 */
export function isOwned(
  row: RemoteRow,
  owners: Owners,
  tipEmails: (sha: string) => readonly string[],
): boolean {
  const author = row.evidence.pr?.author
  if (typeof author === 'string' && author !== '' && owners.logins.size > 0) {
    return owners.logins.has(author.toLowerCase())
  }
  return tipEmails(row.evidence.sha).some((email) => owners.emails.has(email))
}

/** An email as git prints it, without its angle brackets, lower-cased. */
function bare(email: string): string {
  return email.trim().replace(/^<|>$/g, '').toLowerCase()
}

/** Why `--mine` has no forge account for `remote`, as the start of a note. */
function noUser(remote: RemoteInfo): string {
  const status = remote.provider
  const why =
    status === null
      ? 'no provider'
      : !status.available
        ? `\`${status.tool}\` is not installed`
        : !status.authenticated
          ? `\`${status.tool}\` is not signed in`
          : `\`${status.tool}\` did not name the account`
  return `\`--mine\` found no signed-in account for \`${remote.name}\` (${why})`
}
