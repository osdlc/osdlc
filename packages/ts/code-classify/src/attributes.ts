/**
 * The Linguist attributes a repository sets in `.gitattributes`
 * (`linguist-generated`, `linguist-vendored`, `linguist-documentation`), read
 * with `git check-attr` so every `.gitattributes` in the tree, and the user's
 * global one, apply exactly as git applies them.
 *
 * Paths go to git on stdin, so a long list never meets an argument-length limit, and the
 * caller can pass its own runner. That is why this runs git through the command seam and
 * not through `@osdlc/typed-git`'s `checkAttr`, which takes the paths as arguments.
 */

import { spawnRunnerAsync, type AsyncCommandRunner } from '@osdlc/command-seam'

/**
 * What `.gitattributes` says about one file; an absent key is unspecified.
 *
 * @experimental
 */
export interface LinguistAttributes {
  generated?: boolean
  vendored?: boolean
  documentation?: boolean
}

const ATTRS = {
  'linguist-generated': 'generated',
  'linguist-vendored': 'vendored',
  'linguist-documentation': 'documentation',
} as const

/** `set`/`true` is true, `unset`/`false` is false, anything else unspecified. */
function truth(info: string): boolean | undefined {
  if (info === 'set' || info === 'true') return true
  if (info === 'unset' || info === 'false') return false
  return undefined
}

/**
 * The Linguist attributes of `paths` (relative to `root`), keyed by path. Paths
 * with none set are left out. Outside a git checkout, or when git fails, the
 * result is empty: there is no `.gitattributes` to honour.
 *
 * @experimental
 */
export async function readLinguistAttributes(
  root: string,
  paths: readonly string[],
  opts: { runner?: AsyncCommandRunner } = {},
): Promise<Map<string, LinguistAttributes>> {
  const out = new Map<string, LinguistAttributes>()
  if (paths.length === 0) return out
  const runner = opts.runner ?? spawnRunnerAsync('git')
  const result = await runner.run(['check-attr', '-z', '--stdin', ...Object.keys(ATTRS)], {
    cwd: root,
    input: paths.join('\0'),
  })
  if (result.exitCode !== 0) return out
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [path, attr, info] = [fields[i]!, fields[i + 1]!, fields[i + 2]!]
    const key = ATTRS[attr as keyof typeof ATTRS]
    const value = truth(info)
    if (key === undefined || value === undefined) continue
    let entry = out.get(path)
    if (entry === undefined) out.set(path, (entry = {}))
    entry[key] = value
  }
  return out
}
