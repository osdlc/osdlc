/**
 * The per-PR review state and its compare-and-swap writes.
 *
 * One ref per PR on the remote, `refs/pr-review/<pr>`. Each commit on it holds a single
 * `state.json`; its parent is the previous state commit, so the ref's history is the audit log and
 * the commit message names the event. The PR is the record; this ref is an index over it that a
 * skill rebuilds from the PR when it is missing or stale (`rebuild`).
 *
 * Every write is compare-and-swap: fetch the ref, compute the new state, push with a lease on the
 * old value. A lost race refetches and recomputes once, then exits 3.
 *
 * git goes through `@osdlc/typed-git`. It has no verb for `hash-object`, `mktree` or `update-ref`,
 * so those three run through its `rawChecked` with hand-built argv.
 *
 * The module also bundles into a standalone script that runs under plain node, so it imports
 * nothing Bun-only.
 */
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git, type PushRejection, type PushReport } from '@osdlc/typed-git/client'

import { Exit, errText } from './exit.ts'

const IDENT_ENV = {
  GIT_AUTHOR_NAME: 'pr-review',
  GIT_AUTHOR_EMAIL: 'pr-review@local',
  GIT_COMMITTER_NAME: 'pr-review',
  GIT_COMMITTER_EMAIL: 'pr-review@local',
  // Keeps git's error text matchable.
  LC_ALL: 'C',
}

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

/** The git client and remote every state operation works against. */
export interface Store {
  git: Git
  /** A remote name or URL. */
  remote: string
}

/**
 * A git client for state work in `cwd`. Outside a git repository every git call would fail, even
 * with a URL remote, so point git at a cached bare repository under the temp dir instead; it only
 * holds the state refs and objects.
 */
export function openGit(cwd: string, runner: CommandRunner = spawnRunner('git')): Git {
  const probe = new Git(cwd, { runner, env: IDENT_ENV })
  if (probe.soft.gitDir() !== null) return probe
  const dir = join(tmpdir(), 'review-state-git')
  if (!existsSync(join(dir, 'HEAD'))) {
    try {
      probe.rawChecked(['init', '--bare', '--quiet', dir])
    } catch (e) {
      throw new Exit(1, `git init failed: ${errText(e)}`)
    }
  }
  return new Git(cwd, { runner, gitDir: dir, env: IDENT_ENV })
}

export const liveRef = (pr: number | string): string => `refs/pr-review/${pr}`
export const archiveRef = (pr: number | string): string => `refs/pr-review/archive/${pr}`

/** Run `fn`; a git failure becomes exit 1 naming `what`. */
function gitStep<T>(what: string, fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof Exit) throw e
    throw new Exit(1, `${what} failed: ${errText(e)}`)
  }
}

/** Fetch the live ref into the local one. Returns the commit sha, or null when the remote has none. */
export function fetchState(s: Store, pr: number | string): string | null {
  const ref = liveRef(pr)
  const r = s.git.try.fetch(s.remote, `+${ref}:${ref}`, { quiet: true })
  if (r.ok) return gitStep('fetch', () => s.git.resolveRef(ref))
  const detail = r.error.detail ?? ''
  if (/couldn't find remote ref/i.test(detail)) {
    gitStep('update-ref', () => s.git.rawChecked(['update-ref', '-d', ref]))
    return null
  }
  throw new Exit(1, `fetch failed: ${detail.trim() || r.error.message}`)
}

/** Read state.json at a commit. Corrupt state is an error, unless `tolerant` (rebuild), which gets null. */
export function readState(s: Store, sha: string | null, tolerant = false): ReviewState | null {
  if (!sha) return null
  try {
    const text = s.git.showAtRev(sha, 'state.json')
    const state = JSON.parse(text ?? '') as ReviewState | null
    if (!state || typeof state !== 'object' || !Array.isArray(state.findings))
      throw new Error('shape')
    return state
  } catch {
    if (tolerant) return null
    throw new Exit(1, 'corrupt state; run rebuild')
  }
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
  return gitStep('commit', () => {
    const blob = s.git
      .rawChecked(['hash-object', '-w', '--stdin'], {
        input: JSON.stringify(state, null, 2) + '\n',
      })
      .stdout.trim()
    const tree = s.git
      .rawChecked(['mktree'], { input: `100644 blob ${blob}\tstate.json\n` })
      .stdout.trim()
    return s.git.commitTree(tree, {
      message,
      parents: parents.filter((p): p is string => Boolean(p)),
    })
  })
}

// Only compare-and-swap rejections are a lost race: the client-side lease check (`stale`,
// `non-fast-forward`, `already-exists`) and the server-side one when another writer moved the ref
// between the advertisement and the update (`lock-failed`). A hook rejection or a permission error
// is none of these and stays a failure.
const LOST_RACE = new Set<PushRejection>([
  'stale',
  'non-fast-forward',
  'already-exists',
  'lock-failed',
])

/**
 * Compare-and-swap push of `sha` onto `ref`, expecting the remote to hold `old` (null = absent).
 * Returns true on success, false on a lost race.
 */
export function casPush(s: Store, ref: string, old: string | null, sha: string): boolean {
  return pushed(
    'push',
    gitStep('push', () =>
      s.git.push(s.remote, `${sha}:${ref}`, { forceWithLease: { ref, expect: old } }),
    ),
  )
}

/** Delete `ref` on the remote while it still holds `old`. True on success, false on a lost race. */
export function casDelete(s: Store, ref: string, old: string): boolean {
  return pushed(
    'delete',
    gitStep('delete', () =>
      s.git.push(s.remote, ref, { delete: true, forceWithLease: { ref, expect: old } }),
    ),
  )
}

function pushed(what: string, report: PushReport): boolean {
  for (const r of report.refs) {
    if (r.flag !== '!') continue
    if (LOST_RACE.has(r.rejection)) return false
    throw new Exit(1, `${what} failed: ${r.detail ?? report.stderr.trim()}`)
  }
  return true
}

/** Point the local ref at `sha`. The push already landed, so a failure here is ignored: a caller must not retry and write twice. */
export function setLocalRef(s: Store, ref: string, sha: string): void {
  try {
    s.git.rawChecked(['update-ref', ref, sha])
  } catch {
    // The remote holds the state; the next read refetches it.
  }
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
    const old = fetchState(s, pr)
    const result = fn(readState(s, old, tolerant))
    if (!result.state) return result.out
    const sha = commitState(s, result.state, [old], `${event} #${pr}`)
    if (casPush(s, liveRef(pr), old, sha)) {
      setLocalRef(s, liveRef(pr), sha)
      return result.out
    }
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
