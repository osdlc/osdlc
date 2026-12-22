/**
 * What a sweep is asked to look at, checked before anything is read: the
 * kinds of row, the remote, the provider, the branch, and whether the targets
 * are remote URLs. A plan records the result.
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { parseAuthors } from './authors.ts'
import { resolveBranch } from './branches.ts'
import { gitClient } from './git-client.ts'
import { PROVIDER_CHOICES } from './providers/index.ts'
import { isRemoteUrl } from './remote-mirror.ts'
import { expandTilde } from './resolve.ts'
import type { Runners, SweepOptions } from './sweep.ts'
import { KINDS, RepoCleanerError, type Kind, type SweptWith } from './types.ts'

const LOCAL: readonly Kind[] = ['worktree', 'branch']

/**
 * The sweep `targets` and `opts` ask for, as a plan records it. Throws a
 * {@link RepoCleanerError} for options that contradict each other or would
 * have no effect, before anything is read.
 */
export function sweptWith(
  targets: readonly string[],
  opts: Omit<
    SweepOptions,
    | Exclude<keyof Runners, 'git'>
    | 'annotate'
    | 'onProgress'
    | 'onWarn'
    | 'cacheDir'
    | 'sizes'
    | 'sizeTimeoutMs'
  >,
): SweptWith & { urls: boolean } {
  const cwd = opts.cwd ?? process.cwd()
  const conflict = (message: string): never => {
    throw new RepoCleanerError('conflict', message)
  }
  if (targets.some((t) => t.trim() === '')) {
    throw new RepoCleanerError('bad-input', 'a target is empty')
  }
  const only = opts.only === undefined ? undefined : [...new Set(opts.only)]
  const unknown = (only ?? []).filter((k) => !(KINDS as readonly string[]).includes(k))
  if (unknown.length > 0) {
    throw new RepoCleanerError(
      'bad-input',
      `unknown kind(s) ${unknown.join(', ')}: expected ${KINDS.join(', ')}`,
    )
  }
  if (only !== undefined && only.length === 0) {
    throw new RepoCleanerError('bad-input', 'only names no kind')
  }
  const asked = opts.remotes === undefined ? [] : [...new Set(opts.remotes)]
  const bad = asked.find((r) => r !== r.trim() || r.startsWith('-'))
  if (bad !== undefined) {
    throw new RepoCleanerError('bad-input', `bad remote name ${JSON.stringify(bad)}`)
  }
  if (
    opts.provider !== undefined &&
    !(PROVIDER_CHOICES as readonly string[]).includes(opts.provider)
  ) {
    throw new RepoCleanerError('bad-input', `unknown provider ${JSON.stringify(opts.provider)}`)
  }

  const exists = (t: string): boolean => existsSync(resolve(cwd, expandTilde(t)))
  const isUrl = targets.map((t) => isRemoteUrl(t, exists))
  const urls = isUrl.some(Boolean)
  // `--remote upstream`, with a space, reads `upstream` as a target: refuse a
  // target that names no directory but does name a remote of the checkout here.
  const loose = targets.filter((t, i) => !isUrl[i] && !exists(t))
  if (loose.length > 0) {
    const listed = gitClient(cwd, opts.git).try.remotes()
    const slip = listed.ok ? loose.find((t) => listed.value.includes(t)) : undefined
    if (slip !== undefined) conflict(`${slip} is a remote, not a directory: write --remote=${slip}`)
  }
  if (urls && !isUrl.every(Boolean)) {
    conflict('a remote URL target sweeps remote branches only; sweep it apart from checkouts')
  }
  if (urls && only !== undefined && only.some((k) => k !== 'remote')) {
    conflict('a remote URL has only remote branches; drop --local, --worktrees and --branches')
  }
  if (urls && opts.branch !== undefined) {
    conflict('--branch reads one branch of a checkout; it does not take a remote URL')
  }
  if (urls && opts.offline === true) {
    conflict('a remote URL target is fetched to be swept; --offline would have no effect')
  }
  if (opts.branch !== undefined && targets.length > 1) {
    conflict(`--branch sweeps one repository; ${targets.length} targets given`)
  }
  // A remote URL is swept through a clone whose only remote is its origin.
  const remotes = urls
    ? ['']
    : asked.length > 0
      ? asked
      : (only ?? []).includes('remote')
        ? ['']
        : []
  const remote = remotes.length > 0
  if (asked.length > 0 && only !== undefined && !only.includes('remote')) {
    conflict(`remotes name remote branches, but only ${only.join(',')} leaves them out`)
  }
  if (opts.fetch === true && opts.offline === true) {
    conflict('--fetch and --offline contradict each other')
  }
  if (opts.offline === true && !remote) {
    conflict(
      '--offline has no effect without remote rows (--remote or --all): nothing is fetched anyway',
    )
  }
  const authors = parseAuthors(opts.authors ?? [])
  const byAuthor = opts.mine === true || authors.logins.size + authors.emails.size > 0
  if (byAuthor && !remote) {
    conflict(
      `${opts.mine === true ? '--mine' : '--author'} has no effect without remote rows (--remote or --all): local rows are not filtered`,
    )
  }
  const asksPrs = remote || opts.localPrs === true
  if (opts.provider !== undefined && !asksPrs) {
    conflict(
      '--provider has no effect without remote rows (--remote or --all) or --pick-review-older-than: pull requests are looked up only for them',
    )
  }
  const kinds: Kind[] = urls
    ? ['remote']
    : only !== undefined
      ? KINDS.filter((k) => only.includes(k))
      : remote
        ? [...LOCAL, 'remote']
        : [...LOCAL]
  // `HEAD` is the branch checked out at the target, resolved here so the
  // options checked before the sweep are the ones the plan records.
  let branch = opts.branch ?? null
  if (branch === 'HEAD') {
    const at = targets[0] === undefined ? cwd : resolve(cwd, expandTilde(targets[0]))
    try {
      branch = resolveBranch('HEAD', gitClient(at, opts.git))
    } catch (err) {
      throw new RepoCleanerError('conflict', err instanceof Error ? err.message : String(err))
    }
  }
  if (opts.fetch === true && !kinds.some((k) => k !== 'remote')) {
    conflict('--fetch fetches for local rows; remote rows fetch their remotes anyway')
  }
  return {
    only: kinds,
    remotes,
    fetch: opts.fetch === true,
    offline: opts.offline === true,
    against: opts.against ?? null,
    provider: asksPrs ? (opts.provider ?? 'auto') : 'none',
    branch,
    // Recorded only when given, so a plan without them reads as before.
    ...(opts.mine === true ? { mine: true } : {}),
    ...(authors.logins.size + authors.emails.size > 0
      ? { authors: [...authors.logins, ...authors.emails] }
      : {}),
    urls,
  }
}
