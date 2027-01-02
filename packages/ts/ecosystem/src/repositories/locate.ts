/**
 * Finding a person's checkouts of a repository: scan the roots, read each
 * checkout's `origin`, and match it.
 *
 * typed-git does the git work: `scanForCheckouts` walks a root,
 * `Git#mainCheckout` finds a worktree's main checkout, and `readRemote` and
 * `sameRepo` read and match a remote. This module is the osdlc policy over
 * them: which roots, and one row per repository.
 *
 * A repository kept as a bare store has no main checkout, only worktrees. The
 * scan finds it two ways: at a folder whose `.git` is the bare repository
 * (`proj/.git` a file reading `gitdir: ./.bare`, or a bare `proj/.git`
 * folder), where the walk stops, and at a worktree the walk reaches itself,
 * wherever the store is. Each repository is resolved once, by its real common
 * directory, and a store's row is the worktree on its own HEAD branch, else
 * its first worktree by path (see `storeCheckout`), else, when git lists none
 * on disk, the first one the walk reaches, which for this goes on into the
 * store's folder (see `movedInFolder`). The same holds for a
 * worktree of any bare repository the walk reaches.
 */

import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import {
  DEFAULT_MAX_DEPTH,
  Git,
  readRemote,
  sameRepo,
  scanForCheckouts,
  withoutRepositoryVars,
  type RemoteRepo,
  type RepoCoordinate,
} from '@osdlc/typed-git'

import {
  isDirectory,
  resolveRoots,
  type ResolvedRoots,
  type RootsOptions,
  type RootsSource,
} from './roots.ts'

/** A checkout of a repository, found under a root. */
export interface LocatedCheckout {
  /**
   * The main checkout, absolute. A linked worktree under a root counts as its
   * main checkout. A repository kept as a bare store, which has no main
   * checkout, counts as the worktree on the store's HEAD branch, else its
   * first worktree by path, else, when git lists none on disk, the first one
   * the walk reaches, in the store's folder too.
   */
  path: string
  /** What its `origin` names, with an SSH config alias resolved. */
  origin: RemoteRepo
}

/** Options for {@link CheckoutLocator} and {@link locateCheckout}. */
export interface LocateOptions extends RootsOptions {
  /**
   * Levels below each root to look, and below a bare store's folder when git
   * lists its worktrees but none is on disk. Defaults to typed-git's
   * `DEFAULT_MAX_DEPTH`.
   */
  maxDepth?: number | undefined
}

/** A checkout the scan found: its main checkout (or the worktree that stands for a bare store), and its `origin` read as written. */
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
   * deeper, and to raise `maxDepth`. Directories in a bare store's folder,
   * looked in for a renamed worktree, are not counted.
   */
  get depthLimited(): number {
    this.scanned()
    return this.limited
  }

  /**
   * Every checkout whose `origin` names `target`: owner and name in any
   * letter case, and the host when both name one. Each repository appears
   * once, as its main checkout or, for a bare store, the worktree that
   * stands for it (see {@link LocatedCheckout.path}), sorted by path. `[]`
   * when none matches.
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
   * Every checkout under the roots that has a readable `origin`, one per
   * repository. This resolves the SSH config alias of every one.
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
    const { maxDepth = DEFAULT_MAX_DEPTH, onWarn } = this.opts
    const runner = withoutRepositoryVars(this.opts.runner)
    const index: ScannedCheckout[] = []
    // The real common directory of each repository already met: its worktrees
    // and its main checkout share it, so each of the rest costs two git calls, or three
    // for a store's folder.
    const seen = new Set<string>()
    let depthLimited = 0
    for (const root of this.resolved.roots) {
      const scan = scanForCheckouts(root, { maxDepth, onWarn })
      depthLimited += scan.depthLimited
      for (const found of scan.checkouts) {
        // The walk follows symlinks, so work on what the entry points to.
        const dir = realpathOr(found)
        const git = gitAt(dir, runner)
        // Only the top of a working tree counts, or a folder whose .git is a bare
        // repository: a broken .git makes git answer with a repository around the root
        // (see gitAt), and that repository is not bare.
        const top = isWorkTreeTop(git)
        if (!top && !isBare(git)) continue
        const commonDir = git.try.gitCommonDir()
        if (!commonDir.ok || commonDir.value === null) continue
        const common = realpathOr(commonDir.value)
        if (seen.has(common)) continue
        const path = top
          ? checkoutOf(git, dir, common, runner)
          : (storeCheckout(git, common, runner) ??
            movedInFolder(git, dir, common, runner, { maxDepth, onWarn }))
        // Not marked as met: a worktree the walk reaches later may still stand for the store.
        if (path === null) continue
        seen.add(common)
        const url = gitAt(path, runner).try.remoteGetUrl('origin')
        if (!url.ok || url.value === null) continue
        const asWritten = readRemote(url.value, AS_WRITTEN)
        if (asWritten !== null) index.push({ path, url: url.value, asWritten })
      }
    }
    this.limited = depthLimited
    return index.sort(byPath)
  }
}

/** Orders by `path`, as plain strings. */
function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/**
 * The checkout that stands for the repository of the working tree `dir`,
 * whose real common directory is `common`. A checkout whose `.git` folder is
 * the common directory is its own main checkout. A linked worktree resolves
 * to its main checkout, when git names one and it is the top of a working
 * tree. Otherwise (a bare store, or a `--separate-git-dir` repository whose
 * main worktree folder is gone) {@link storeCheckout} picks one of its
 * worktrees, and `dir` itself stands when it finds none: a worktree moved
 * without `git worktree move` works, but git lists it at its old path until
 * `git worktree repair`. typed-git's `mainCheckout` answers null for a
 * store such as `proj/.bare`, but `proj` for a bare `proj/.git`, which is no
 * working tree, so its answer is checked.
 */
function checkoutOf(git: Git, dir: string, common: string, runner: CommandRunner): string {
  if (common === join(dir, '.git')) return dir
  const main = git.try.mainCheckout()
  // A failed mainCheckout falls through to the store's worktrees, as a null one does.
  if (main.ok && main.value !== null) {
    const path = realpathOr(main.value)
    if (path === dir || isWorkTreeTop(gitAt(path, runner))) return path
  }
  return storeCheckout(git, common, runner) ?? dir
}

/** A resolver that resolves nothing, so `readRemote` reads a host as written. */
const AS_WRITTEN = (): null => null

/**
 * Whether `remote`, read with its host as written, could name `want` once an
 * SSH config alias in it is resolved: the same name, and the same owner, in
 * any letter case. Resolving an alias changes the host, and on a host that
 * keeps a nested group whole (`group/sub`) the owner too, from the last
 * segment of the path to all of it. So a wanted owner that ends in
 * `/<the remote's owner>` passes as well.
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
 * `true` exactly when both hold. It compares no paths, which differ in letter
 * case on a case-insensitive disk.
 */
function isWorkTreeTop(git: Git): boolean {
  const out = git.try.revParse('--is-inside-work-tree', '--show-cdup')
  return out.ok && out.value === 'true'
}

/** Whether git, in the directory `git` is bound to, finds a bare repository. */
function isBare(git: Git): boolean {
  const out = git.try.revParse('--is-bare-repository')
  return out.ok && out.value === 'true'
}

/**
 * The checkout that stands for a repository kept as a bare store, `git` bound
 * to the store or to one of its worktrees and `common` the store's real
 * path, or null when it has none: the
 * worktree on the store's own HEAD branch (`main` in a store cloned from a
 * repository whose default branch is `main`), as near as a store comes to a
 * main checkout, else the first worktree by real path. git lists worktrees in
 * no set order, so the sort makes the answer the same on every scan and from
 * every worktree the walk reaches. git lists a worktree whose folder is gone
 * until it is pruned, so each is checked to be the top of a working tree.
 * Its worktrees are followed wherever they are, as a linked worktree is
 * followed to its main checkout.
 */
function storeCheckout(git: Git, common: string, runner: CommandRunner): string | null {
  const listed = git.try.worktrees()
  if (!listed.ok) return null
  const trees = listed.value
    .filter((w) => !w.bare)
    .map((w) => ({ path: realpathOr(w.path), branch: w.branch }))
    .sort(byPath)
  const head = storeHead(common, runner)
  const onHead = trees.filter((t) => head !== null && t.branch === head)
  const usable = (t: { path: string }): boolean => isWorkTreeOf(t.path, common, runner)
  return (onHead.find(usable) ?? trees.find(usable))?.path ?? null
}

/**
 * Whether `path`, a real path, is the top of a working tree of the repository
 * whose real common directory is `common`. A path reused by another clone (its
 * worktree removed with rm -rf, no prune) is the top of a working tree too, so
 * its common directory is compared.
 */
function isWorkTreeOf(path: string, common: string, runner: CommandRunner): boolean {
  const at = gitAt(path, runner)
  if (!isWorkTreeTop(at)) return false
  const own = at.try.gitCommonDir()
  return own.ok && own.value !== null && realpathOr(own.value) === common
}

/**
 * The first worktree by real path, inside the store's folder `dir`, of the
 * bare store at `common`, or null when there is none. For a store whose
 * worktrees git lists only at paths that are gone: one renamed in place
 * without `git worktree move` works, but the walk of the roots stops at `dir`
 * and never reaches it. A worktree git has no record of cannot work, so when
 * git lists none at all nothing is walked: `dir` may be a home directory with
 * its dotfiles in a bare store.
 *
 * `opts` is the walk's, with `maxDepth` counted from `dir`. What it leaves
 * unopened is not counted in `depthLimited`: a worktree deleted and never
 * pruned leaves a store here on every scan, and the count would blame it for
 * any repository not found.
 */
function movedInFolder(
  git: Git,
  dir: string,
  common: string,
  runner: CommandRunner,
  opts: { maxDepth: number; onWarn: ((message: string) => void) | undefined },
): string | null {
  if (opts.maxDepth < 1) return null
  const listed = git.try.worktrees()
  if (!listed.ok || listed.value.every((w) => w.bare)) return null
  const found = subfolders(dir)
    .filter((sub) => realpathOr(sub) !== common)
    // The walk stops at `dir` itself, so it starts one level below.
    .flatMap((sub) => scanForCheckouts(sub, { ...opts, maxDepth: opts.maxDepth - 1 }).checkouts)
    .map(realpathOr)
    .sort()
  return found.find((path) => isWorkTreeOf(path, common, runner)) ?? null
}

/** The folders directly in `dir` that the walk looks at: none whose name starts with a dot, unless it is a checkout. */
function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith('.') || existsSync(join(dir, name, '.git')))
      .map((name) => join(dir, name))
      .filter(isDirectory)
  } catch {
    return []
  }
}

/**
 * The branch the HEAD of the store at `common` names, as a short name, or
 * null when it names none. Read in the store, since in a worktree HEAD is the
 * worktree's. The store is named with `--git-dir`: under
 * `safe.bareRepository=explicit` git refuses a bare repository it finds only
 * by running inside it.
 */
function storeHead(common: string, runner: CommandRunner): string | null {
  const ref = new Git(common, { gitDir: common, runner }).try.symbolicRef('HEAD')
  if (!ref.ok || ref.value === null || !ref.value.startsWith('refs/heads/')) return null
  return ref.value.slice('refs/heads/'.length)
}

/**
 * A client for `dir`, a real path. `GIT_CEILING_DIRECTORIES` is its parent,
 * so git does not search above `dir` for a repository: when git cannot use a
 * `.git` (an empty or half-made folder), it searches upward and answers with a
 * repository around the root, such as a dotfiles repository at the home
 * directory. The scan still checks git's answer, since git splits the variable
 * on the path delimiter with no escaping, so a parent named `a:b` defeats it.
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

/**
 * `path` with every symlink resolved, in the letter case git reports, or `path` as given when it
 * cannot be resolved.
 */
function realpathOr(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}
