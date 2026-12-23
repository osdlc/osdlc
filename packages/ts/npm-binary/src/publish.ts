/**
 * Publish a product's packages: platform packages first, the launcher last, so
 * its optional dependencies already exist on the registry when it lands.
 * A version the registry already has is skipped, so a half-finished run is
 * safe to re-run.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  type AsyncCommandRunner,
  failureText,
  spawnRunnerAsync,
  type StreamRunner,
  streamRunner,
} from '@osdlc/command-seam'

/** What {@link publishPackages} did, as `name@version` in publish order. */
export interface PublishResult {
  /** Published by this run (or, with `dryRun`, that would be). */
  published: string[]
  /** Already on the registry, so not published again. */
  skipped: string[]
}

/** Options for {@link publishPackages}. */
export interface PublishOptions {
  /** The platform package directories, each with its package.json. */
  platformDirs: readonly string[]
  /** The launcher package directory. Published last. */
  launcherDir: string
  /** Runs `npm publish --dry-run` instead. */
  dryRun?: boolean
  /** Runs `npm view`. Defaults to the `npm` on `PATH`; a test passes a fake. */
  viewRunner?: AsyncCommandRunner
  /**
   * Runs `npm publish` with npm's output shown live. Defaults to the `npm` on
   * `PATH`; a test passes a fake.
   */
  publishRunner?: StreamRunner
}

/** The fields of a package.json that publishing reads. */
interface PackageJson {
  name: string
  version: string
  publishConfig?: Record<string, unknown> | null
}

/**
 * The `npm view` arguments that ask whether this version is published. npm's
 * config can come from the environment (`npm run --silent` sets `loglevel`), so
 * the two settings the answer is read from are fixed here: errors are printed,
 * and output is not JSON.
 */
function viewArguments({ name, version, publishConfig }: PackageJson): string[] {
  const argv = ['view', `${name}@${version}`, 'version', '--loglevel=error', '--no-json']
  // `npm publish` reads `registry` and `@scope:registry` from publishConfig;
  // `npm view` does not. Pass them all on, so npm picks the same one for both.
  for (const [key, registry] of Object.entries(publishConfig ?? {})) {
    if (/^(@.*:)?registry$/.test(key) && typeof registry === 'string') {
      argv.push(`--${key}=${registry}`)
    }
  }
  return argv
}

/**
 * Publishes each package with `npm publish` from its directory, the platform
 * packages in order and the launcher last. It first asks the registry
 * (`npm view <name>@<version> version`, on the registry the package's
 * `publishConfig` names, if any) for every package at once, and
 * skips the ones already there. Throws before publishing anything when a
 * lookup fails for any reason but "not found" (E404), and on the first failed
 * publish. npm uses its own login and each package's `publishConfig`, so set
 * `publishConfig.tag` to publish a prerelease under a tag other than `latest`.
 * Returns which packages were published and which were skipped.
 */
export async function publishPackages({
  platformDirs,
  launcherDir,
  dryRun = false,
  viewRunner = spawnRunnerAsync('npm'),
  publishRunner = streamRunner('npm'),
}: PublishOptions): Promise<PublishResult> {
  const packages = await Promise.all(
    [...platformDirs, launcherDir].map(async (dir) => {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson
      const { name, version } = manifest
      const viewArgv = viewArguments(manifest)
      const view = await viewRunner.run(viewArgv, { cwd: dir })
      // E404 means this version (or the whole package) is not there. Any other
      // failure, such as no network or no login, leaves it unknown, so stop.
      if (view.exitCode !== 0 && !view.stderr.includes('E404')) {
        throw new Error(`npm ${viewArgv.join(' ')} failed in ${dir}: ${failureText(view)}`)
      }
      // npm publishes `v1.0.0` and `1.0.0+build` as `1.0.0`.
      const asPublished = version.trim().replace(/^[=v]+|\+.*$/g, '')
      const published = view.exitCode === 0 && view.stdout.trim() === asPublished
      return { dir, name, version, published }
    }),
  )
  const argv = ['publish', ...(dryRun ? ['--dry-run'] : [])]
  const result: PublishResult = { published: [], skipped: [] }
  for (const { dir, name, version, published } of packages) {
    if (published) {
      result.skipped.push(`${name}@${version}`)
      continue
    }
    const run = publishRunner.run(argv, { cwd: dir })
    if (run.exitCode !== 0) throw new Error(`npm ${argv.join(' ')} failed in ${dir}`)
    result.published.push(`${name}@${version}`)
  }
  return result
}
