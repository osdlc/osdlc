/**
 * Finding a person's checkouts of a repository: scan the roots, read each
 * checkout's `origin`, and match it.
 *
 * typed-git does the git work: `scanForCheckouts` walks a root,
 * `Git#mainCheckout` finds a worktree's main checkout, and `readRemote` and
 * `sameRepo` read and match a remote. This module is the osdlc policy over
 * them: which roots, and one row per repository.
 */

import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import {
  Git,
  readRemote,
  sameRepo,
  scanForCheckouts,
  withoutRepositoryVars,
  type RemoteRepo,
  type RepoCoordinate,
} from '@osdlc/typed-git'

import { resolveRoots, type ResolvedRoots, type RootsOptions, type RootsSource } from './roots.ts'

/** A checkout of a repository, found under a root. */
export interface LocatedCheckout {
  /** The main checkout, absolute. A linked worktree under a root counts as its main checkout. */
  path: string
  /** What its `origin` names, with an SSH config alias resolved. */
  origin: RemoteRepo
}

/** Options for {@link CheckoutLocator} and {@link locateCheckout}. */
export interface LocateOptions extends RootsOptions {
  /** Levels below each root to look. Defaults to typed-git's `DEFAULT_MAX_DEPTH`. */
  maxDepth?: number | undefined
}

/** A checkout the scan found: its main checkout, and its `origin` read as written. */
interface ScannedCheckout {
  path: string
  url: string
  /** `origin` with its host as written, an SSH config alias not yet resolved. */
  asWritten: RemoteRepo
  /** `origin` with an alias resolved, once something has asked for it. */
  origin?: RemoteRepo | null | undefined
}

/**
 * Finds checkouts by their `origin`, scanning the roots once.
 *
 * The roots are resolved when the locator is made, so {@link roots} and
 * {@link file} are there for a caller's messages before any scan. The scan
 * runs on the first {@link locate} and builds one index, which every later
 * call reads: a run with many targets makes one locator and scans once.
 *
 * The scan reads each `origin` as written. An SSH config alias in it is
 * resolved, through `resolveAlias` or `ssh -G`, only for a checkout that
 * {@link locate} finds by owner and name, or when {@link checkouts} lists
 * them all. So the hosts of checkouts that name another repository never
 * reach ssh.
 */
export class CheckoutLocator {
  private readonly opts: LocateOptions
  private readonly resolved: ResolvedRoots
  private index: ScannedCheckout[] | undefined
  private limited = 0

  /** Resolves the roots. Throws when `OSDLC_REPOSITORIES` is relative. */
  constructor(opts: LocateOptions = {}) {
    this.opts = opts
    this.resolved = resolveRoots(opts)
  }

  /** The directories searched: existing, absolute, each once. */
  get roots(): readonly string[] {
    return this.resolved.roots
  }

  /** Whether the roots came from `repositories.yaml` or are the defaults. */
  get source(): RootsSource {
    return this.resolved.source
  }

  /** The path of `repositories.yaml`, which may not exist. */
  get file(): string {
    return this.resolved.file
  }

  /**
   * Directories the walk left unopened because `maxDepth` stopped it there,
   * summed over the roots. Scans the roots if no {@link locate} has yet. A
   * count above zero is a reason to tell the person a checkout may sit
   * deeper, and to raise `maxDepth`.
   */
  get depthLimited(): number {
    this.scanned()
    return this.limited
  }

  /**
   * Every checkout whose `origin` names `target`: owner and name in any
   * letter case, and the host when both name one. Each repository's main
   * checkout appears once, sorted by path. `[]` when none matches.
   *
   * `target` is a {@link RepoCoordinate} or a string `owner/name` or
   * `host/owner/name` (see {@link parseRepoTarget}).
   *
   * Only a checkout whose `origin`, read as written, could name `target` has
   * an SSH config alias in it resolved.
   */
  locate(target: string | RepoCoordinate): LocatedCheckout[] {
    const want = typeof target === 'string' ? parseRepoTarget(target) : target
    return this.scanned()
      .filter((c) => mayName(c.asWritten, want))
      .flatMap((c) => this.located(c))
      .filter((c) => sameRepo(c.origin, want))
  }

  /**
   * Every checkout under the roots that has a readable `origin`, one per main
   * checkout. This resolves the SSH config alias of every one.
   */
  checkouts(): readonly LocatedCheckout[] {
    return this.scanned().flatMap((c) => this.located(c))
  }

  private scanned(): readonly ScannedCheckout[] {
    this.index ??= this.scan()
    return this.index
  }

  /** `c` with its `origin`'s alias resolved, once; none when it then names no repository. */
  private located(c: ScannedCheckout): LocatedCheckout[] {
    if (c.origin === undefined) c.origin = readRemote(c.url, this.opts.resolveAlias)
    return c.origin === null ? [] : [{ path: c.path, origin: c.origin }]
  }

  private scan(): ScannedCheckout[] {
    const { maxDepth, onWarn } = this.opts
    const runner = withoutRepositoryVars(this.opts.runner)
    const index: ScannedCheckout[] = []
    const seen = new Set<string>()
    let depthLimited = 0
    for (const root of this.resolved.roots) {
      const scan = scanForCheckouts(root, {
        ...(maxDepth === undefined ? {} : { maxDepth }),
        ...(onWarn === undefined ? {} : { onWarn }),
      })
      depthLimited += scan.depthLimited
      for (const found of scan.checkouts) {
        // The walk follows symlinks, so work on what the entry points to.
        const dir = realpathOr(found)
        const git = gitAt(dir, runner)
        // Only a directory that is itself the top of a working tree counts.
        // When git cannot use its `.git` (an empty or half-made folder), it
        // searches upward and answers with a repository around the root, such
        // as a dotfiles repository at the home directory. The ceiling stops
        // that search, but git splits it on the path delimiter with no
        // escaping, so a parent named `a:b` defeats it. Asking git whether
        // `dir` is a work tree's top holds either way, and compares no paths,
        // which differ in letter case on a case-insensitive disk.
        if (!isWorkTreeTop(git)) continue
        // A worktree and its main checkout resolve to one row.
        const main = git.try.mainCheckout()
        if (!main.ok || main.value === null) continue
        const path = realpathOr(main.value)
        if (seen.has(path)) continue
        seen.add(path)
        const url = gitAt(path, runner).try.remoteGetUrl('origin')
        if (!url.ok || url.value === null) continue
        const asWritten = readRemote(url.value, AS_WRITTEN)
        if (asWritten !== null) index.push({ path, url: url.value, asWritten })
      }
    }
    this.limited = depthLimited
    return index.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }
}

/** A resolver that resolves nothing, so `readRemote` reads a host as written. */
const AS_WRITTEN = (): null => null

/**
 * Whether `remote`, read with its host as written, could name `want` once an
 * SSH config alias in it is resolved: the same name, and the same owner, in
 * any letter case. Resolving an alias changes the host, and on a host that
 * keeps a nested group whole (`group/sub`) the owner too, from the last
 * segment of the path to all of it. So an owner that ends in `/<owner>`
 * passes as well.
 */
function mayName(remote: RemoteRepo, want: RepoCoordinate): boolean {
  if (remote.repo.toLowerCase() !== want.repo.toLowerCase()) return false
  const owner = remote.owner.toLowerCase()
  const wanted = want.owner.toLowerCase()
  return wanted === owner || wanted.endsWith(`/${owner}`)
}

/**
 * Whether the directory `git` is bound to is the top of a working tree: git
 * says it is inside one (`--is-inside-work-tree`), and the way up to its top
 * is empty (`--show-cdup`). `--show-cdup` alone is empty in a directory whose
 * `.git` is a bare repository too. revParse trims, so the two lines read as
 * `true` exactly when both hold.
 */
function isWorkTreeTop(git: Git): boolean {
  const out = git.try.revParse('--is-inside-work-tree', '--show-cdup')
  return out.ok && out.value === 'true'
}

/**
 * A client for `dir`, a real path. `GIT_CEILING_DIRECTORIES` is its parent,
 * so git does not search above `dir` for a repository. The scan still checks
 * git's answer, since a parent path holding the path delimiter cannot be
 * written in the variable.
 */
function gitAt(dir: string, runner: CommandRunner): Git {
  return new Git(dir, { env: { GIT_CEILING_DIRECTORIES: dirname(dir) }, runner })
}

/**
 * Every checkout whose `origin` names `target`, scanning the roots once for
 * this call. A caller with more than one target makes one
 * {@link CheckoutLocator} instead.
 */
export function locateCheckout(
  target: string | RepoCoordinate,
  opts: LocateOptions = {},
): LocatedCheckout[] {
  return new CheckoutLocator(opts).locate(target)
}

/**
 * `owner/name` or `host/owner/name` as a {@link RepoCoordinate}. `owner/name`
 * carries no host, so it matches a checkout on any host. Throws on any other
 * shape.
 */
export function parseRepoTarget(text: string): RepoCoordinate {
  const parts = text.trim().split('/')
  if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => p !== '')) {
    const [a, b, c] = parts as [string, string, string | undefined]
    return c === undefined ? { owner: a, repo: b } : { host: a, owner: b, repo: c }
  }
  throw new Error(`'${text}' is not owner/name or host/owner/name`)
}

function realpathOr(path: string): string {
  try {
    // The native call gives the name as stored, the letter case git reports.
    return realpathSync.native(path)
  } catch {
    return path
  }
}
