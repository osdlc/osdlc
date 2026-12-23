import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** `path` with the platform's separators written as `/`, the form git and reports use. */
export function posix(path: string): string {
  return path.split(sep).join('/')
}

/**
 * Whether the `/`-separated relative `path` is `dir` or lies under it; `''`
 * is the root and holds every path.
 */
export function isWithin(path: string, dir: string): boolean {
  return dir === '' || path === dir || path.startsWith(`${dir}/`)
}

/**
 * `path`, resolved against `from`, as a `/`-separated path relative to
 * `root` (`.` for `root` itself); null when it lies outside `root`. A name
 * that only starts with `..`, such as `..odd`, is inside. `root` is a real
 * path, so an absolute `path` outside it is tried again with its folder's
 * real path, then its own: a shell's `$PWD` keeps the symlinks it went through.
 */
export function relativeWithin(root: string, path: string, from: string = root): string | null {
  const inside = (full: string): string | null => {
    const rel = relative(root, full)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
    return rel === '' ? '.' : posix(rel)
  }
  const full = resolve(from, path)
  const rel = inside(full)
  if (rel !== null || !isAbsolute(path)) return rel
  return inside(join(realPath(dirname(full)), basename(full))) ?? inside(realPath(full))
}

/** `path` with symlinks followed, as far down as it exists. */
function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const dir = dirname(path)
    return dir === path ? path : join(realPath(dir), basename(path))
  }
}
