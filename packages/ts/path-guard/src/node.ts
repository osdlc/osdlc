// The `@osdlc/path-guard/node` entry: the real disk, through Node `fs`.

import { readlinkSync, realpathSync, statSync } from 'node:fs'
import { posix } from 'node:path'

import { PathGuard } from './guard.ts'
import { WINDOWS, joinPath, type Resolver } from './resolve.ts'
import { components } from './text.ts'

export {
  existingPathInside,
  openContainedFile,
  readContainedFile,
  realPathInside,
  type ContainedFile,
  type ContainedPath,
} from './contained.ts'

/**
 * The real filesystem. On POSIX a `..` is resolved physically, as the OS
 * `realpath` does: `link/..` is the parent of the link's target.
 * `realpathSync` cannot be trusted with that: it folds `..` as text, in the
 * path and in each link's target. `realpathSync.native` asks the OS, which
 * reads a target as the kernel does. The `..` in the path itself are taken one
 * at a time. On macOS and Windows
 * the answer has the case each name has on disk, and on Windows short (8.3)
 * names are expanded.
 *
 * @example
 * ```ts
 * nodeResolver.realpath('/tmp') // '/private/tmp' on macOS, '/tmp' on Linux
 * ```
 */
export const nodeResolver: Resolver = {
  realpath(path) {
    if (path === '') throw fsError('ENOENT', path)
    if (WINDOWS) return realpathSync.native(path)
    const { absolute, segs } = components(path)
    let current = absolute ? '/' : '.'
    // The names since the last `..`, joined at once: one by one is quadratic in a long path.
    let names: string[] = []
    const joined = () => (names.length === 0 ? current : joinPath(current, names.join('/')))
    for (const seg of segs) {
      if (seg === '..') {
        const at = joined()
        const real = realpathSync.native(at)
        if (!statSync(real).isDirectory()) throw fsError('ENOTDIR', at)
        current = posix.dirname(real)
        names = []
      } else names.push(seg)
    }
    return realpathSync.native(joined())
  },
  readlink: (path) => readlinkSync(path),
}

/**
 * A {@link PathGuard} over {@link nodeResolver}, with no warning handler. Build
 * `new PathGuard(nodeResolver, { onWarning })` to hear about Windows names.
 *
 * @example
 * ```ts
 * nodeGuard.resolve('/srv/data', 'notes/a.md') // '/srv/data/notes/a.md'
 * nodeGuard.realPath('/tmp/does-not-exist/x') // '/private/tmp/does-not-exist/x' on macOS
 * ```
 */
export const nodeGuard: PathGuard = new PathGuard(nodeResolver)

function fsError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code })
}
