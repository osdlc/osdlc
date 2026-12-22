/**
 * Sweep a remote with no checkout of your own: a clone of it, kept in
 * repo-cleaner's cache directory, stands in for the checkout.
 *
 * The clone is `--no-checkout`, so no files are written outside `.git`. It is
 * not a partial (`--filter=blob:none`) clone: the patch comparison that
 * finds squash-merged branches reads file contents, and a partial clone
 * fetches them over the network one comparison at a time, which made a sweep
 * of a few hundred branches take minutes instead of seconds. It is kept
 * rather than thrown away so a plan written from it can be applied later: the
 * plan names the clone's directory, and `clean` re-sweeps and pushes deletes
 * from there. A later run reuses it, and the sweep's fetch brings it up to
 * date.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import { systemDirs } from '@osdlc/cli-tool'
import { parseRemoteRepo } from '@osdlc/typed-git'

import { VENDOR_DIRS } from './devlink.ts'
import { gitClient } from './git-client.ts'
import { sizeOf } from './size.ts'

/** A remote URL that cannot be mirrored, or a mirror that cannot be made or reused. */
export class RemoteMirrorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteMirrorError'
  }
}

/** Characters kept in a directory name; anything else becomes `-`. */
const UNSAFE = /[^A-Za-z0-9._-]+/g

/**
 * `text` with every URL's credentials removed: the user-info before the last
 * `@` of a `scheme://` URL's host part (a password may hold an `@`, `?` or `#` unescaped), and any query string or fragment. For a message or a name
 * that must not carry a token.
 */
export function redactUrl(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/gi, '$1')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, '$1')
}

/**
 * The directory name for `url`'s mirror: readable `host-owner-repo`, then a
 * hash of the whole URL so two URLs never share a mirror. The readable part
 * is read from the URL with its credentials, query and fragment removed, so a
 * token never reaches the name.
 */
export function mirrorName(url: string): string {
  const hash = createHash('sha256').update(url).digest('hex').slice(0, 12)
  const parsed = parseRemoteRepo(redactUrl(url))
  const readable =
    parsed === null
      ? 'remote'
      : `${parsed.host}-${parsed.owner}-${parsed.repo}`.replace(UNSAFE, '-')
  return `${readable.replace(/^[.-]+/, '')}-${hash}`
}

/**
 * Why `dir` is not a mirror of `url` — or of whatever it was cloned from, when
 * `url` is omitted — or null when it is. A mirror's `origin` has one fetch URL
 * and pushes to that URL alone, so a delete cannot be sent elsewhere. Read from
 * git's config, not `git remote get-url`: a `url.*.insteadOf` or
 * `pushInsteadOf` in the user's own config applied to the clone too, and does
 * not make it another repository's. One in the mirror's config is refused, as
 * is a config file it includes or a per-worktree one, which could hold one.
 */
export function mirrorProblem(
  dir: string,
  url?: string,
  opts: { git?: CommandRunner | undefined } = {},
): string | null {
  const git = gitClient(dir, opts.git)
  const fetch = git.try.configGetAll('remote.origin.url')
  const push = git.try.configGetAll('remote.origin.pushurl')
  const rewrites = git.try.configGetRegexp(
    '^((url|include|includeif)\\.|extensions\\.worktreeconfig$)',
    { scope: 'local' },
  )
  if (!fetch.ok || !push.ok || !rewrites.ok || fetch.value.length === 0) {
    return `${dir} has no readable origin remote`
  }
  const [from] = fetch.value
  if (fetch.value.length !== 1 || from === undefined) {
    return `${dir} has ${fetch.value.length} origin URLs`
  }
  if (url !== undefined && from !== url) return `${dir} is a mirror of another URL`
  if (push.value.some((to) => to !== from) || rewrites.value.length > 0) {
    return `${dir} pushes somewhere other than the URL it was cloned from`
  }
  return null
}

/**
 * The directory of `url`'s mirror under `cacheDir`, cloned on first use. An
 * existing mirror is reused as it is, once {@link mirrorProblem} finds
 * nothing wrong with it; the sweep's own fetch brings it up to date. A first
 * clone goes to a sibling directory and is renamed into place, so a clone
 * that fails leaves nothing behind, and a run that loses a race to clone the
 * same URL uses the winner's clone. Messages carry the URL with its
 * credentials removed.
 *
 * @throws RemoteMirrorError when `url` is empty or looks like an option, when
 *   the clone fails, or when the directory is not a mirror of `url`.
 */
export function ensureMirror(
  url: string,
  cacheDir: string,
  opts: { git?: CommandRunner | undefined } = {},
): string {
  if (url === '' || url.startsWith('-')) {
    throw new RemoteMirrorError(`not a remote URL: ${JSON.stringify(redactUrl(url))}`)
  }
  const shown = redactUrl(url)
  const dir = join(cacheDir, mirrorName(url))
  if (existsSync(dir)) {
    const problem = mirrorProblem(dir, url, opts)
    if (problem !== null) {
      throw new RemoteMirrorError(
        `${problem}, not a mirror of ${shown}; remove the directory and run again`,
      )
    }
    return dir
  }
  mkdirSync(dirname(dir), { recursive: true })
  const staging = `${dir}.partial-${process.pid}`
  rmSync(staging, { recursive: true, force: true })
  try {
    gitClient(dirname(dir), opts.git).clone(url, staging, {
      quiet: true,
      noCheckout: true,
    })
    renameSync(staging, dir)
  } catch (err) {
    rmSync(staging, { recursive: true, force: true })
    // Another run cloned the same URL first and won the rename: use its clone.
    if (existsSync(dir) && mirrorProblem(dir, url, opts) === null) return dir
    const detail =
      (err as { failure?: { detail?: string } }).failure?.detail ??
      (err instanceof Error ? err.message : String(err))
    throw new RemoteMirrorError(
      `cannot clone ${shown}: ${redactUrl(detail.split(url).join(shown)).trim()}`,
    )
  }
  return dir
}

/** One entry of the mirror cache, as `cache list` reports it. */
export interface CachedMirror {
  /** The entry's directory. */
  dir: string
  /** The URL it was cloned from, credentials removed; null when there is none to read. */
  url: string | null
  /** Bytes on disk under the directory, as `du` counts them; 0 when `du` could not say. */
  bytes: number
  /** A clone left behind by a run that stopped before it finished. */
  partial: boolean
  /** What {@link mirrorProblem} found; null for a usable mirror and for a partial clone. */
  problem: string | null
}

const PARTIAL = /\.partial-\d+$/

/** Every entry under `cacheDir`, sorted by directory; none when the cache does not exist. */
export function listMirrors(
  cacheDir: string,
  opts: { git?: CommandRunner | undefined; du?: CommandRunner | undefined } = {},
): CachedMirror[] {
  if (!existsSync(cacheDir)) return []
  return readdirSync(cacheDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const dir = join(cacheDir, name)
      const bytes = sizeOf(dir, { du: opts.du }) ?? 0
      if (PARTIAL.test(name)) return { dir, url: null, bytes, partial: true, problem: null }
      const problem = mirrorProblem(dir, undefined, opts)
      const urls = gitClient(dir, opts.git).try.configGetAll('remote.origin.url')
      const url = urls.ok && urls.value.length > 0 ? redactUrl(urls.value[0]!) : null
      return { dir, url, bytes, partial: false, problem }
    })
}

/**
 * The mirror directory `url` would use under `cacheDir`, when there is one;
 * null when there is none. The lookup is by name, the same one
 * {@link ensureMirror} clones to, so the URL must be the one the sweep was
 * given, credentials included.
 */
export function cachedMirrorOf(url: string, cacheDir: string): string | null {
  const dir = join(cacheDir, mirrorName(url))
  return existsSync(dir) ? dir : null
}

/**
 * True when `target` names a remote rather than a directory: a URL with a
 * scheme (`https://`, `ssh://`, `file://`), or the scp form `[user@]host:path`
 * that names no directory on disk. A Windows drive path is never one.
 */
export function isRemoteUrl(target: string, exists: (path: string) => boolean): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return true
  if (/^[a-z]:[\\/]/i.test(target)) return false
  return /^(?:[^@/:\\]+@)?[^/:\\]+:(?!\/\/).+$/.test(target) && !exists(target)
}

/** Where remote URL targets' clones are kept: `repo-cleaner/remotes` under the user's cache directory. */
export function defaultCacheDir(env: Record<string, string | undefined> = process.env): string {
  return systemDirs(VENDOR_DIRS, { env }).standalone('repo-cleaner').cache().app('remotes').path
}
