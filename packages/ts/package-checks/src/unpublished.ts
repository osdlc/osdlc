/**
 * Finds the libraries CI cannot publish until their owner has done the first
 * step by hand. `package-checks publish` does that step for all of them.
 *
 *   package-checks unpublished
 *
 * It compares the checkout with npm and crates.io, and needs no login:
 *
 * - An npm package needs `stage` when it is not on npm, or when npm has only
 *   its placeholder. `stage` skips what is done, so a package that only waits
 *   for CI is safe to name again.
 * - A crate needs `first-release` when it is not on crates.io, or when it is
 *   held back and has no release tag, so its setup is not finished.
 * - A crate that is set up and still held back needs a pull request that
 *   removes the hold.
 * - A new version of a library that is past its first release is listed apart:
 *   CI publishes it.
 *
 * Private packages, crates in the `unreleasedCrates` setting, and crates whose
 * `publish` list names only other registries are left out.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { Git } from '@osdlc/typed-git'

import { loadConfig, type PackageChecksConfig } from './config.ts'
import { indexEntries, otherRegistries, USER_AGENT, type CargoMetadata } from './crates-io.ts'
import { holds } from './first-release.ts'
import { capture } from './run.ts'

/** A placeholder version: `stage` publishes `0.0.1-stage`, and some older ones are `0.0.0-stage`. */
const IS_PLACEHOLDER = /^0\.0\.\d+-stage$/

/** A library in the checkout whose version its registry lacks, or whose setup is not finished. */
export interface Unpublished {
  name: string
  version: string
  /** What to name on the command line: a package folder, or a crate. */
  target: string
  /** What the registry has. */
  state: string
  /**
   * What it waits for: `first`, its first release; `hold`, a pull request that
   * removes its release hold; `ci`, the release workflow.
   */
  step: 'first' | 'hold' | 'ci'
}

/** What {@link findUnpublished} found in each registry. */
export interface UnpublishedReport {
  npm: Unpublished[]
  crates: Unpublished[]
}

/** Every version of `name` on npm, or null when it is not there. */
export async function npmVersions(name: string): Promise<string[] | null> {
  const res = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`, {
    // The short form of the document: versions without their readmes.
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.npm.install-v1+json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`npm returned ${res.status} for ${name}`)
  return Object.keys(((await res.json()) as { versions?: object }).versions ?? {})
}

/** The public npm packages of the pnpm workspace that are not published at their version. */
async function npmPackages(root: string, scope: string | null): Promise<Unpublished[]> {
  if (!existsSync(join(root, 'pnpm-workspace.yaml'))) return []
  const packages = JSON.parse(
    capture('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], root),
  ) as { name?: string; version?: string; path: string; private?: boolean }[]
  const found = await Promise.all(
    packages.map(async ({ name, version, path, private: hidden }): Promise<Unpublished | null> => {
      if (hidden || name === undefined || version === undefined) return null
      if (scope !== null && !name.startsWith(`${scope}/`)) return null
      const versions = await npmVersions(name)
      if (versions?.includes(version)) return null
      const target = relative(root, path).split(sep).join('/')
      if (versions === null) return { name, version, target, state: 'not on npm', step: 'first' }
      const real = versions.filter((v) => !IS_PLACEHOLDER.test(v))
      return real.length === 0
        ? { name, version, target, state: 'npm has only the placeholder', step: 'first' }
        : { name, version, target, state: `npm has ${real.at(-1)}`, step: 'ci' }
    }),
  )
  return found.filter((p) => p !== null)
}

/** The workspace crates that are not published at their version, or still held back. */
async function crates(root: string, settings: PackageChecksConfig): Promise<Unpublished[]> {
  const workspace = join(root, settings.rustWorkspace)
  if (!existsSync(join(workspace, 'Cargo.toml'))) return []
  const metadata = JSON.parse(
    capture('cargo', ['metadata', '--format-version', '1', '--no-deps'], workspace),
  ) as CargoMetadata
  const file = join(workspace, 'release-plz.toml')
  const releasePlz = existsSync(file) ? readFileSync(file, 'utf8') : null
  let remote: Set<string> | undefined
  /** The release tags on origin, read once and only when a crate needs them. */
  const tags = async () =>
    (remote ??= new Set(
      new Git(root).lsRemote('origin', undefined, { tags: true }).map((r) => r.ref),
    ))
  const found = await Promise.all(
    metadata.packages.map(async (pkg): Promise<Unpublished | null> => {
      const { name, version, manifest_path } = pkg
      if (settings.unreleasedCrates.includes(name) || otherRegistries(pkg) !== null) return null
      const crate = { name, version, target: name }
      const entries = await indexEntries(name)
      if (entries === null) return { ...crate, state: 'not on crates.io', step: 'first' }
      const held = holds(name, readFileSync(manifest_path, 'utf8'), releasePlz)
      if (held.length > 0) {
        // first-release makes the tag last, so a tag means the crate is set up.
        const tag = `refs/tags/${name}/v${version}`
        const published = entries.some((e) => e.vers === version)
        return published && !(await tags()).has(tag)
          ? { ...crate, state: 'on crates.io, but its setup is not finished', step: 'first' }
          : { ...crate, state: `remove its hold in ${held.join(' and ')}`, step: 'hold' }
      }
      if (entries.some((e) => e.vers === version)) return null
      return { ...crate, state: `crates.io has ${entries.at(-1)!.vers}`, step: 'ci' }
    }),
  )
  return found.filter((c) => c !== null)
}

/** Compares the checkout at `root` with npm and crates.io. */
export async function findUnpublished(root: string): Promise<UnpublishedReport> {
  const settings = loadConfig(root)
  const [npm, rust] = await Promise.all([npmPackages(root, settings.scope), crates(root, settings)])
  return { npm, crates: rust }
}

/** The report as text, with the command to run. */
export function unpublishedText({ npm, crates }: UnpublishedReport): string {
  const line = (u: Unpublished) => `  ${u.name} ${u.version}: ${u.state}`
  const part = (title: string, step: Unpublished['step'], all: Unpublished[]): string[] => {
    const lines = all.filter((u) => u.step === step).map(line)
    return lines.length === 0 ? [] : [[title, ...lines].join('\n')]
  }
  const first = [
    ...part('npm: needs a first release', 'first', npm),
    ...part('crates.io: needs a first release', 'first', crates),
  ]
  return [
    ...(first.length > 0
      ? [...first, 'Publish them all: pnpm exec package-checks publish']
      : ['No library needs a first release.']),
    ...part('Published. Needs a pull request, so CI releases the next version', 'hold', crates),
    ...part('Left to CI', 'ci', [...npm, ...crates]),
  ].join('\n\n')
}
