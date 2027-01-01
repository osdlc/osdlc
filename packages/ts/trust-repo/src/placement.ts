/**
 * Two questions about folders on disk, answered without running git: whether a
 * store lies inside the repository it would grant, and which main checkout a
 * linked worktree belongs to.
 */

import { lstat, readFile, readlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'

import { resolveTrustRoot } from './paths.ts'

/**
 * Thrown by `trust` when the store's folder is the repository to trust, or is
 * inside it. Whoever can write in that repository could write its grant.
 *
 * @experimental
 */
export class TrustStoreInRepositoryError extends Error {
  /** The store's folder, as the options place it. */
  readonly store: string
  /** The resolved root of the repository that holds it. */
  readonly root: string

  constructor(store: string, root: string) {
    super(
      `the trust store ${store} is inside the repository ${root}, which could grant itself trust; keep the store outside it`,
    )
    this.name = 'TrustStoreInRepositoryError'
    this.store = store
    this.root = root
  }
}

/** Whether the resolved path `inner` is the resolved folder `outer` or under it. */
function isWithin(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`)
}

/**
 * The store's folder and every folder on the way to it, and to the target of
 * each link on the way.
 */
async function placesOnTheWay(dir: string): Promise<Set<string>> {
  const places = new Set<string>()
  const ends = [resolve(dir)]
  for (let end = ends.pop(); end !== undefined; end = ends.pop()) {
    for (let at = end; !places.has(at); at = dirname(at)) {
      places.add(at)
      const target = await readlink(at).catch(() => null)
      if (target !== null) ends.push(resolve(await resolveTrustRoot(dirname(at)), target))
      if (dirname(at) === at) break
    }
  }
  return places.add(dir)
}

/**
 * Whether the store at `dir` is `root`, a resolved root, or inside it, or is
 * reached through it: a link in the repository that leads out of it is still
 * the repository's to change.
 */
export async function isStoreInside(dir: string, root: string): Promise<boolean> {
  for (const place of await placesOnTheWay(dir)) {
    if (isWithin(root, await resolveTrustRoot(place))) return true
  }
  return false
}

/** The path a one-line git file holds, taken from the folder `from` when relative. */
async function pathIn(file: string, from: string, prefix = ''): Promise<string | null> {
  const text = (await readFile(file, 'utf-8')).replace(/[\r\n]+$/, '')
  if (!text.startsWith(prefix) || text.length === prefix.length) return null
  const path = text.slice(prefix.length)
  // Not `join`, which folds a `..` as text; the resolver follows it as git does.
  return isAbsolute(path) ? path : `${from}/${path}`
}

/**
 * The resolved main checkout of the linked worktree at `root`, a resolved root,
 * or null when `root` is not a worktree that a main checkout has registered.
 *
 * A worktree's `.git` is a file that names `<main>/.git/worktrees/<id>`. Any
 * folder can hold such a file, so it proves nothing alone. The `gitdir` file in
 * that folder, which `git worktree add` writes, must name this worktree's `.git`
 * in turn, and a folder cannot write that into another repository. A `.git`
 * that is a link proves nothing either: it can lead to a registered worktree's
 * file. A submodule, and a worktree of a repository whose git folder is not
 * named `.git`, have no main checkout here.
 */
export async function mainCheckoutOf(root: string): Promise<string | null> {
  try {
    const dotGit = `${root}/.git`
    if (!(await lstat(dotGit)).isFile()) return null
    const named = await pathIn(dotGit, root, 'gitdir: ')
    if (named === null) return null
    const own = await resolveTrustRoot(named)
    const common = dirname(dirname(own))
    if (basename(dirname(own)) !== 'worktrees' || basename(common) !== '.git') return null

    const commonNamed = await pathIn(`${own}/commondir`, own)
    if (commonNamed === null || (await resolveTrustRoot(commonNamed)) !== common) return null
    const back = await pathIn(`${own}/gitdir`, own)
    // The last part is compared as written, so a link to a `.git` file is not that file.
    if (back === null || basename(back) !== '.git') return null
    if ((await resolveTrustRoot(dirname(back))) !== root) return null
    return dirname(common)
  } catch {
    return null
  }
}
