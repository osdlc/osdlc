import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { UsageError } from './errors.js'

/**
 * Resolve a spec-relative path against `root` and refuse anything outside it:
 * absolute paths, `..` escapes, and paths or symlinks that resolve outside it
 * or cannot be resolved. A path where nothing is yet passes.
 */
export function containedPath(root: string, path: string): string {
  if (path === '') throw new UsageError('empty path in spec')
  if (isAbsolute(path)) {
    throw new UsageError(`path "${path}" is absolute; spec paths must be relative to --root`)
  }
  const absolute = resolve(root, path)
  const rel = relative(root, absolute)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new UsageError(`path "${path}" escapes --root`)
  }
  let real: string
  let realRoot: string
  try {
    // `.native`: the other one folds a `..` in a link's target as text, which can
    // name another file than the system opens.
    real = realpathSync.native(absolute)
    realRoot = realpathSync.native(root)
  } catch (error) {
    // Where such a link leads cannot be told: one to `/proc/self/fd/0` opens the
    // process's own stdin, for one, which has no path when it is a pipe. Nor can it
    // when the real path is too long to name, or names nothing, though the system
    // opens the file.
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(absolute)
    if (isLink(absolute) || !missing) {
      throw new UsageError(`path "${path}" cannot be resolved`)
    }
    return absolute
  }
  const realRel = relative(realRoot, real)
  if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    throw new UsageError(`path "${path}" escapes --root`)
  }
  return absolute
}

/** Whether `path` is a link, one that leads nowhere included. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}
