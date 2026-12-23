/**
 * The per-PR review state and its compare-and-swap writes.
 *
 * One ref per PR on the remote, `refs/pr-review/<pr>`. Each commit on it holds a single
 * `state.json`; its parent is the previous state commit, so the ref's history is the audit log and
 * the commit message names the event. The PR is the record; this ref is an index over it that a
 * skill rebuilds from the PR when it is missing or stale (`rebuild`).
 *
 * The ref is a lease of `@osdlc/ref-lease`: it fetches the ref, builds the state commit and runs
 * every write as a `git push --force-with-lease`. This module adds what is review state's own: the
 * shape of `state.json`, one retry after a lost race (then exit 3), and the claim rules.
 *
 * The module also bundles into a standalone script that runs under plain node, so it imports
 * nothing Bun-only.
 */
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import {
  buildLeaseCommit,
  casCreate,
  casDelete as leaseDelete,
  casReplace,
  CasFailed,
  fetchRef,
  PayloadUnreadable,
  RefLeaseError,
  RefNotFound,
  type GitOptions,
} from '@osdlc/ref-lease'
import { Git } from '@osdlc/typed-git/client'

import { Exit, errText } from './exit.ts'

/** The file in each state commit. */
const STATE_FILE = 'state.json'
/** Who the state commits are by. */
const IDENTITY = { name: 'pr-review', email: 'pr-review@local' }

export type FindingStatus = 'open' | 'fixed' | 'declined'

export interface Finding {
  id: string
  round: number
  path: string | null
  line: number | null
  title: string
  comment: string | null
  status: FindingStatus
  reason: string | null
  fixedIn: string | null
}

export interface Claim {
  owner: string
  at: string
}

export interface ReviewState {
  schema: 1
  pr: number
  head: string | null
  base: string | null
  round: number
  claim: Claim | null
  findings: Finding[]
}

/** Where git runs, and the remote every state operation works against. */
export interface Store {
  /** The local repository: `cwd`, plus `GIT_DIR` of a cache outside a repository. */
  git: GitOptions
  /** A remote name or URL. */
  remote: string
}

/**
 * The cache folder of this user, open to nobody else. The temp dir can be shared, so a folder that
 * another user made or can open is refused.
 */
function ownCacheDir(): string {
  const uid = process.getuid?.()
  // Absolute, since git may run in another folder than this process.
  const dir = resolve(tmpdir(), uid === undefined ? 'review-state-git' : `review-state-git-${uid}`)
  try {
    mkdirSync(dirname(dir), { recursive: true })
    mkdirSync(dir, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
      throw new Exit(1, `cannot make the cache folder ${dir}: ${errText(e)}`)
  }
  const st = lstatSync(dir)
  // Windows has no uid, and its temp dir normally belongs to one user.
  if (!st.isDirectory() || (uid !== undefined && (st.uid !== uid || (st.mode & 0o077) !== 0)))
    throw new Exit(
      1,
      `the cache folder ${dir} is not a private folder of this user; remove it, or set TMPDIR to a folder of your own`,
    )
  return dir
}

/**
 * Where state work runs for `cwd`. Outside a git repository every git call would fail, even with
 * a URL remote, so point git at a cached bare repository under the temp dir instead; it only holds
 * the state refs and objects. Each user has their own, since git runs what a repository's config
 * says.
 */
export function openGit(cwd: string, runner: CommandRunner = spawnRunner('git')): GitOptions {
  const probe = new Git(cwd, { runner })
  if (probe.soft.gitDir() !== null) return { cwd, runner }
  const dir = ownCacheDir()
  if (!existsSync(join(dir, 'HEAD'))) {
    try {
      // Without --shared=umask, a user's core.sharedRepository would open the folder to others.
      probe.rawChecked(['init', '--bare', '--quiet', '--shared=umask', dir])
    } catch (e) {
      throw new Exit(1, `git init failed: ${errText(e)}`)
    }
  }
  return { cwd, runner, env: { GIT_DIR: dir } }
}

export const liveRef = (pr: number | string): string => `refs/pr-review/${pr}`
export const archiveRef = (pr: number | string): string => `refs/pr-review/archive/${pr}`

/** A ref as fetched: its commit, and the parsed `state.json`, or `undefined` when unreadable. */
export interface Fetched {
  sha: string
  payload: unknown
}

/** Run `fn`; a ref-lease or git failure becomes exit 1 naming `what`. */
function gitStep<T>(what: string, fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof Exit) throw e
    const detail = e instanceof RefLeaseError && 'stderr' in e ? String(e.stderr).trim() : ''
    throw new Exit(1, `${what} failed: ${detail || errText(e)}`)
  }
}

/** Fetch `ref` into the local mirror. Null when the remote has none. */
export function fetchState(s: Store, ref: string): Fetched | null {
  return gitStep('fetch', () => {
    try {
      return fetchRef(s.remote, ref, { ...s.git, payloadFile: STATE_FILE })
    } catch (e) {
      if (e instanceof PayloadUnreadable) return { sha: e.sha, payload: undefined }
      if (!(e instanceof RefNotFound)) throw e
      // The remote has none: drop a local mirror left from an earlier fetch.
      new Git(s.git.cwd ?? process.cwd(), {
        ...(s.git.runner ? { runner: s.git.runner } : {}),
        ...(s.git.env ? { env: { ...s.git.env } } : {}),
      }).rawChecked(['update-ref', '-d', ref])
      return null
    }
  })
}

/** The state in a fetched ref. Corrupt state is an error, unless `tolerant` (rebuild), which gets null. */
export function readState(fetched: Fetched | null, tolerant = false): ReviewState | null {
  if (!fetched) return null
  const state = fetched.payload as ReviewState | null | undefined
  if (state && typeof state === 'object' && Array.isArray(state.findings)) return state
  if (tolerant) return null
  throw new Exit(1, 'corrupt state; run rebuild')
}

export function emptyState(pr: number): ReviewState {
  return { schema: 1, pr, head: null, base: null, round: 0, claim: null, findings: [] }
}

/** Write state as a commit on top of `parents` (none = root commit). Returns the new sha. */
export function commitState(
  s: Store,
  state: ReviewState,
  parents: readonly (string | null)[],
  message: string,
): string {
  const [first = null, ...rest] = parents.filter((p): p is string => Boolean(p))
  return gitStep('commit', () =>
    buildLeaseCommit(state, {
      ...s.git,
      payloadFile: STATE_FILE,
      parentSha: first,
      extraParentShas: rest,
      identity: IDENTITY,
      // ref-lease dates a commit now, to the second. Honour git's own override, as a plain
      // `git commit-tree` would, so a caller (or a test) can pin the date.
      commitDate: s.git.env?.['GIT_COMMITTER_DATE'] ?? process.env['GIT_COMMITTER_DATE'] ?? null,
      message,
    }),
  )
}

/** Run a compare-and-swap write: true when it landed, false when it lost the race. */
function cas(what: string, write: () => void): boolean {
  return gitStep(what, () => {
    try {
      write()
      return true
    } catch (e) {
      if (e instanceof CasFailed) return false
      throw e
    }
  })
}

/**
 * Compare-and-swap push of `sha` onto `ref`, expecting the remote to hold `old` (null = absent).
 * Returns true on success, false on a lost race. The local mirror follows a write that lands.
 */
export function casPush(s: Store, ref: string, old: string | null, sha: string): boolean {
  return cas('push', () =>
    old === null
      ? casCreate(s.remote, ref, sha, s.git)
      : casReplace(s.remote, ref, old, sha, s.git),
  )
}

/** Delete `ref` on the remote while it still holds `old`. True on success, false on a lost race. */
export function casDelete(s: Store, ref: string, old: string): boolean {
  return cas('delete', () => leaseDelete(s.remote, ref, old, s.git))
}

/**
 * Fetch, apply `fn(state|null)`, push. `fn` returns { state, out } to write or { out } alone to
 * skip the write. A lost race refetches and recomputes once.
 */
export function mutate<T>(
  s: Store,
  pr: number | string,
  event: string,
  fn: (cur: ReviewState | null) => { state?: ReviewState; out: T },
  { tolerant = false }: { tolerant?: boolean } = {},
): T {
  for (let attempt = 0; attempt < 2; attempt++) {
    const old = fetchState(s, liveRef(pr))
    const result = fn(readState(old, tolerant))
    if (!result.state) return result.out
    const sha = commitState(s, result.state, [old?.sha ?? null], `${event} #${pr}`)
    if (casPush(s, liveRef(pr), old?.sha ?? null, sha)) return result.out
  }
  throw new Exit(3, `lost the race for ${liveRef(pr)} twice`)
}

/** Exit 4 when a different owner holds a claim younger than `staleMs`. */
export function refuseForeignClaim(
  state: ReviewState | null,
  owner: string,
  staleMs: number,
): void {
  const c = state?.claim
  if (c && c.owner !== owner && Date.now() - Date.parse(c.at) < staleMs) {
    throw new Exit(4, `claimed by ${c.owner}`, { claim: c })
  }
}
