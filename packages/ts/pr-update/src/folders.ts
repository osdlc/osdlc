/**
 * The folders pr-update keeps its clones and worktrees in: the mode it makes them with, and the
 * check every walk applies before it uses or removes anything in one (D-0005, "Clone step 1").
 * A leaf module, so the code that makes folders and the code that checks them share one rule
 * without an import cycle.
 */

import { lstatSync, statSync, type Stats } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

import { realOr } from './real-path.ts'

/**
 * Whether a file belongs to the person running pr-update. The default, {@link ownedByMe},
 * compares the owner's uid on POSIX; a test injects its own, since it cannot change an owner.
 */
export type OwnedCheck = (st: Stats) => boolean

/** The owner's uid is this process's. On Windows, which has no uid, every file passes. */
export const ownedByMe: OwnedCheck = (st) =>
  typeof process.getuid !== 'function' || st.uid === process.getuid()

/**
 * The mode pr-update makes its folders with: never writable by group or others, whatever the
 * umask (a umask can only take bits away). Every folder pr-update makes in its own directories
 * is made with it, so its own check never refuses one.
 */
export const FOLDER_MODE = 0o755

/** What is wrong with a folder, and how to put it right. */
export interface FolderProblem {
  problem: string
  fix?: string
  /** Set when the problem is that a folder could not be read: the error the read gave. */
  readError?: unknown
}

/** A problem's fix as the end of a message, `; <fix>`, or `''` when it names none. */
export const fixSuffix = (p: FolderProblem): string => (p.fix === undefined ? '' : `; ${p.fix}`)

/**
 * Who the check is run for. Each defaults to this process's; a test injects others, since it
 * cannot change its platform, uid or primary group.
 */
export interface GroupOptions {
  /**
   * Default `process.platform`. On `win32` no ownership or mode check is made: NTFS ACLs are not
   * read, mode bits mean nothing there, and {@link ownedByMe} passes every file (no uid).
   */
  platform?: NodeJS.Platform | undefined
  /** Default `process.getuid()`. */
  uid?: number | undefined
  /** The primary group. Default `process.getgid()`. */
  gid?: number | undefined
}

/** How a folder is checked, beyond its owner. */
export interface FolderCheckOptions extends GroupOptions {
  /** The fix to name for a folder others can write to. Default: `chmod go-w <dir>`. */
  fix?: ((dir: string) => string) | undefined
}

/**
 * Whether a folder whose group is `folderGid` belongs to a group of the person's alone: a user
 * private group, the setup where each user's primary group has the user's own id and no other
 * member (the default on Ubuntu, Debian and Fedora, where the umask is 002). Never on macOS,
 * where every user's primary group is the shared `staff`.
 */
function privateGroup(folderGid: number, opts: GroupOptions): boolean {
  const platform = opts.platform ?? process.platform
  const uid = opts.uid ?? process.getuid?.()
  const gid = opts.gid ?? process.getgid?.()
  return platform !== 'darwin' && uid !== undefined && gid === uid && folderGid === gid
}

/**
 * What is wrong with `dir`, whose stat is `st`, and how to fix it; null when nothing is. It must
 * belong to the person running pr-update, and on POSIX no one else may be able to write to it,
 * since they could otherwise put a folder of their own where a clone or worktree goes:
 * - writable by all (`o+w`) is refused, sticky bit or not;
 * - writable by its group (`g+w`) is refused, unless the group is the person's private group
 *   (`privateGroup`: not macOS, and the folder's group, the primary group and the uid are one
 *   number). Under a umask of 002 with user private groups, every folder a person makes is
 *   like that.
 *
 * A filesystem with no Unix permissions (exFAT, FAT, an SMB share) shows every folder as
 * writable by all, so it is refused too.
 */
export function folderProblem(
  dir: string,
  st: Stats,
  owned: OwnedCheck,
  opts: FolderCheckOptions = {},
): FolderProblem | null {
  if (!owned(st)) return { problem: `${dir} belongs to another user` }
  if ((opts.platform ?? process.platform) === 'win32') return null
  const fix = (opts.fix ?? ((d: string) => `run \`chmod go-w ${d}\``))(dir)
  if ((st.mode & 0o002) !== 0) return { problem: `${dir} can be written by anyone`, fix }
  if ((st.mode & 0o020) !== 0 && !privateGroup(st.gid, opts)) {
    return {
      problem: `${dir} can be written by its group, which is not a private group of yours`,
      fix,
    }
  }
  return null
}

/**
 * What is wrong with `root` (followed if it is a symbolic link) or the folders `between` it and
 * something under it, as far as they exist ({@link folderProblem}; a folder between may not be a
 * symbolic link), and how to fix it; null when nothing is. One that cannot be read (a folder
 * above it cannot be searched) is a problem too.
 */
export function foldersProblem(
  root: string,
  between: readonly string[],
  owned: OwnedCheck = ownedByMe,
  opts: FolderCheckOptions = {},
): FolderProblem | null {
  for (const [dir, look] of [
    [root, statOrNull],
    ...between.map((d) => [d, lstatOrNull] as const),
  ] as const) {
    let st: Stats | null
    try {
      st = look(dir)
    } catch (e) {
      return { problem: `${dir} cannot be read`, readError: e }
    }
    if (st === null) break
    if (st.isSymbolicLink()) return { problem: `${dir} is a symbolic link` }
    const why = folderProblem(dir, st, owned, opts)
    if (why !== null) return why
  }
  return null
}

/**
 * What is wrong with the folders between `root` and `path` ({@link foldersProblem}), or with
 * `path` itself, which must be the person's own; null when nothing is. Every walk that removes
 * something asks it first: nothing is removed from a folder someone else could write to.
 *
 * A folder that cannot be read throws, as reading it would.
 *
 * `root` is compared by its real path (`realOr`), since `path` may come from git, which names a
 * worktree by its real path, while `root` is spelled as configured. A `path` spelled through
 * `root` is read under the real root. The folders between are not resolved, so one that is a
 * symbolic link is still refused. A `path` that is not under `root` either way, as when a folder
 * between is a link out of it, is refused.
 */
export function placeProblem(
  root: string,
  path: string,
  owned: OwnedCheck,
  check: FolderCheckOptions,
): string | null {
  const real = realOr(root)
  const at = within(root, path) ? resolve(real, relative(root, path)) : resolve(path)
  if (!within(real, at)) return `${path} is not under ${root}`
  const between: string[] = []
  for (let d = dirname(at); within(real, d) && !same(d, real); d = dirname(d)) between.unshift(d)
  const folders = foldersProblem(real, between, owned, check)
  // A removal walk reports what it cannot read as a failure, not as a folder it refused.
  if (folders?.readError !== undefined) throw folders.readError
  if (folders !== null) return `${folders.problem}${fixSuffix(folders)}`
  const st = lstatOrNull(path)
  return st !== null && !owned(st) ? `${path} belongs to another user` : null
}

/** Whether `path` is `root` or under it, compared without case on Windows and macOS. */
function within(root: string, path: string): boolean {
  const r = fold(resolve(root))
  const p = fold(resolve(path))
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep)
}

function same(a: string, b: string): boolean {
  return fold(resolve(a)) === fold(resolve(b))
}

/** Windows and macOS compare file names without case by default. */
function fold(path: string): string {
  return process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path
}

/**
 * `lstat` of `path`, or null when nothing is there (`ENOENT`, or `ENOTDIR`: a file where a folder
 * on the way should be). Any other error is thrown, so a path that cannot be read, such as one
 * under a folder the person cannot search (`EACCES`), is never taken for a missing one: a check
 * would pass it, and a walk would skip what it should report. The one copy every module uses.
 */
export function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw e
  }
}

/**
 * Whether nothing is at `path` (a symbolic link is followed): only `ENOENT` and `ENOTDIR` say so,
 * as for {@link lstatOrNull}. A path that cannot be read is not gone, where `existsSync` answers
 * the same for both.
 */
export function isGone(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}

/** `stat` of `path` (a symbolic link is followed), or null when nothing is there, as for {@link lstatOrNull}. */
function statOrNull(path: string): Stats | null {
  try {
    return statSync(path)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw e
  }
}
