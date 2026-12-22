import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'

// The race-checked helpers of the `./node` entry. They call Node `fs` directly
// and take no `Resolver`, so they cannot be faked. Unlike `PathGuard`, they
// resolve a relative path against the working directory.

/**
 * `path` is `root` or lies under it once both are normalized by `node:path`.
 * Text only: touches no filesystem and follows no symlink.
 */
function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Real path of `path` when it lies under the already-resolved `realRoot`; otherwise null.
 *
 * @throws {Error} What `fs.realpath` throws, such as `ENOENT`, when `path` does not exist.
 * @example
 * ```ts
 * await realPathInside('/vault', '/vault/link-to-outside') // null
 * await realPathInside('/vault', '/vault/a.md') // '/vault/a.md'
 * ```
 */
export async function realPathInside(realRoot: string, path: string): Promise<string | null> {
  const realTarget = await realpath(path)
  return isInside(realRoot, realTarget) ? realTarget : null
}

/**
 * An open file that passed the containment checks of {@link openContainedFile}.
 * `handle` is read-only and non-blocking. `stats` came from that handle. Its `ino` and `dev` are
 * numbers, which round above 2^53; the containment checks compare the exact values.
 * The caller must close `handle`.
 */
export interface ContainedFile {
  handle: FileHandle
  stats: Stats
}

/**
 * Opens `path` when it resolves inside `realRoot`. A target outside is not opened, so an outside
 * FIFO cannot hang the call. After the open, `path` is resolved again, and the handle is accepted
 * only when it is the file `lstat` finds at that real path (same device and inode). So a file or
 * parent directory swapped for a symlink before the open is refused.
 *
 * One gap remains: a parent directory swapped out, back, and out again across the open, the
 * re-resolve and the `lstat` still passes. Node has no per-component no-follow open to close it.
 *
 * The open is non-blocking, so a FIFO inside the root cannot hang the call either. It also
 * succeeds for a directory or any other file that is not regular, so check `stats.isFile()`
 * before reading.
 *
 * Returns null when a check fails. On a failed check or a throw, this function closes the
 * handle. On success the caller closes `handle`.
 *
 * @throws {Error} What `fs.realpath`, `fs.open`, `FileHandle.stat` or `fs.lstat` throws, such as
 * `ENOENT`, when `path` does not exist or vanishes during the check.
 * @example
 * ```ts
 * const file = await openContainedFile(realRoot, '/vault/a.md')
 * if (file !== null) {
 *   try {
 *     if (file.stats.isFile()) console.log(await file.handle.readFile('utf8'))
 *   } finally {
 *     await file.handle.close()
 *   }
 * }
 * ```
 */
export async function openContainedFile(
  realRoot: string,
  path: string,
): Promise<ContainedFile | null> {
  if ((await realPathInside(realRoot, path)) === null) return null
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stats = await handle.stat()
    // As bigints: a number rounds an inode above 2^53, which NTFS can give, so two files could
    // compare equal.
    const opened = await handle.stat({ bigint: true })
    const realPath = await realPathInside(realRoot, path)
    // lstat, not stat: a final component swapped for a symlink after the re-resolve reports the
    // link's inode, so the handle no longer matches.
    const resolved = realPath === null ? null : await lstat(realPath, { bigint: true })
    if (resolved !== null && resolved.dev === opened.dev && resolved.ino === opened.ino) {
      return { handle, stats }
    }
  } catch (error) {
    await handle.close()
    throw error
  }
  await handle.close()
  return null
}

/**
 * Reads `path` through `openContainedFile`. Returns null when the file is not inside `realRoot`
 * or is not a regular file.
 * Closes the handle itself.
 *
 * @throws {Error} What `fs.realpath`, `fs.open`, `FileHandle.stat`, `fs.lstat` or
 * `FileHandle.readFile` throws, such as `ENOENT`, when `path` does not exist.
 * @example
 * ```ts
 * const bytes = await readContainedFile(realRoot, '/vault/a.md') // Buffer, or null
 * ```
 */
export async function readContainedFile(realRoot: string, path: string): Promise<Buffer | null> {
  const file = await openContainedFile(realRoot, path)
  if (file === null) return null
  try {
    return file.stats.isFile() ? await file.handle.readFile() : null
  } finally {
    await file.handle.close()
  }
}

/** A path that passed {@link existingPathInside}. */
export interface ContainedPath {
  /** Checked real path, the one to read. */
  realPath: string
  /** Lexical path relative to `root`, for URLs: `/` separators on every OS. */
  relativePath: string
}

/**
 * Resolves an existing `path` that stays inside `root` both as written and after symlinks;
 * otherwise null. Returns null, and does not throw, when `path` does not exist.
 *
 * @example
 * ```ts
 * await existingPathInside('/vault', '/vault', '/vault/notes/a.md')
 * // { realPath: '/vault/notes/a.md', relativePath: 'notes/a.md' }
 * ```
 */
export async function existingPathInside(
  root: string,
  realRoot: string,
  path: string,
): Promise<ContainedPath | null> {
  if (!isInside(root, path)) return null
  try {
    const realPath = await realPathInside(realRoot, path)
    if (realPath === null) return null
    return { realPath, relativePath: relative(root, path).split(sep).join('/') }
  } catch {
    return null
  }
}
