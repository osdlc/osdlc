/** Reading the git hooks lefthook, husky and pre-commit configure. */

import { parse as parseToml } from 'smol-toml'

import type { ProviderContext } from '../../contract.ts'
import type { HookDef, Package } from '../../tool.ts'
import { isTable, unique } from '../support/shared.ts'

/**
 * The hooks `git help hooks` lists, except `pre-receive`, `update`,
 * `proc-receive`, `post-receive`, `post-update` and the `p4-*` ones.
 */
export const GIT_HOOKS: readonly string[] = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'post-rewrite',
  'pre-auto-gc',
  'fsmonitor-watchman',
  'post-index-change',
  'sendemail-validate',
  'reference-transaction',
  'push-to-checkout',
]

export const LEFTHOOK_CONFIGS = [
  '/lefthook.yml',
  '/lefthook.yaml',
  '/.lefthook.yml',
  '/.lefthook.yaml',
  '/lefthook.json',
  '/lefthook.toml',
]

export const PRE_COMMIT_CONFIGS = ['/.pre-commit-config.yaml', '/.pre-commit-config.yml']

export const HUSKY_DIR = '/.husky/'

/** The git hooks a lefthook config declares, as top-level keys. */
export async function lefthookHooks(ctx: ProviderContext, config: string): Promise<HookDef[]> {
  const text = await ctx.readText(config)
  if (text === null) return []
  let keys: string[]
  if (config.endsWith('.json')) {
    const parsed = await ctx.readJson(config)
    keys = isTable(parsed) ? Object.keys(parsed) : []
  } else if (config.endsWith('.toml')) {
    try {
      keys = Object.keys(parseToml(text))
    } catch {
      keys = []
    }
  } else {
    keys = [...text.matchAll(/^([A-Za-z][\w-]*)\s*:/gm)].map((m) => m[1]!)
  }
  return unique(keys.filter((k) => GIT_HOOKS.includes(k))).map((name) => ({
    name,
    argv: ['lefthook', 'run', name],
    source: config,
  }))
}

/** The hook scripts directly under `.husky/`. */
export async function huskyHooks(ctx: ProviderContext): Promise<HookDef[]> {
  const files = await ctx.files(HUSKY_DIR)
  return files
    .filter((f) => f.startsWith('.husky/') && GIT_HOOKS.includes(f.slice('.husky/'.length)))
    .sort()
    .map((source) => ({ name: source.slice('.husky/'.length), argv: ['sh', source], source }))
}

/** The hook ids a pre-commit config declares, each run on every file. */
export async function preCommitHooks(ctx: ProviderContext, config: string): Promise<HookDef[]> {
  const text = await ctx.readText(config)
  if (text === null) return []
  const ids = [...text.matchAll(/^[ \t]*-\s*id:\s*['"]?([^'"\s#]+)/gm)].map((m) => m[1]!)
  return unique(ids).map((id) => ({
    name: id,
    argv: ['pre-commit', 'run', id, '--all-files'],
    source: config,
  }))
}

/**
 * husky 9 arms with `husky`; earlier majors with `husky install`. The major
 * comes from the root `package.json`'s husky specifier; with none, 9. A
 * `husky` key that is an alias (`npm:@me/husky@^8`) is under the fork's name in
 * `deps`, and is found when that name contains `husky`.
 */
export function huskyArm(pkg: Package): string[] {
  const manifest = pkg.manifests.packageJson
  const deps = manifest?.deps ?? []
  const spec = (
    deps.find((d) => d.name === 'husky' && !d.specifier.startsWith('npm:')) ??
    (manifest?.dependencies.includes('husky')
      ? deps.find((d) => d.specifier.startsWith('npm:') && d.name.includes('husky'))
      : undefined)
  )?.specifier
  // An alias's own name may hold digits, so only its range is read.
  const range = spec?.replace(/^npm:@?[^@]*@?/, '')
  const major = range === undefined ? undefined : Number(/(\d+)/.exec(range)?.[1])
  return major !== undefined && Number.isFinite(major) && major < 9
    ? ['npx', 'husky', 'install']
    : ['npx', 'husky']
}
