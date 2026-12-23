/**
 * The smoke check of a Nuxt layer, run as `package-checks layer-smoke [dir]`
 * from the layer's own `smoke` script. It packs the layer the way it will be
 * published, makes a scratch Nuxt app that `extends` the tarball, installs the
 * app and runs `nuxt build`. A layer that ships source is only proved by a
 * build that reads that source from `node_modules`.
 *
 * The layer's workspace dependencies, and theirs, are packed too, and the app
 * takes them from those tarballs through pnpm `overrides`. A release bumps a
 * library and its dependents together, and this check runs before the new
 * library version is on npm. Build the dependencies first, because their
 * tarballs must contain dist/.
 *
 * The app installs the layer's peers (`nuxt`, `vue`, `@nuxt/ui`) at the
 * ranges the layer declares. If the layer has `tests/smoke/app.vue`, that file
 * is the app's `app.vue`, so the build can use the layer's components.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { capture, stream } from './run.ts'
import { LAYER_PEERS, type PackageJson } from './shape-ts.ts'

/** The `nuxt.config.ts` of the scratch app. */
export function appConfig(layer: string): string {
  return `export default defineNuxtConfig({
  extends: [${JSON.stringify(layer)}],
  compatibilityDate: '2026-12-01',
  telemetry: false,
})
`
}

/**
 * The `package.json` of the scratch app: the layer's tarball and its peers.
 * `overrides` maps each workspace dependency to the spec the app uses for it.
 */
export function appManifest(
  pkg: PackageJson & { name: string },
  tarball: string,
  overrides: Record<string, string> = {},
): string {
  const peers = Object.fromEntries(
    LAYER_PEERS.map((name) => [name, pkg.peerDependencies?.[name] ?? 'latest']),
  )
  return JSON.stringify(
    {
      name: 'layer-smoke-app',
      private: true,
      type: 'module',
      dependencies: { ...peers, [pkg.name]: `file:${tarball}` },
      pnpm: { overrides },
    },
    null,
    2,
  )
}

/** The names `pkg` installs through a `workspace:` range. */
function workspaceRanges(pkg: PackageJson): string[] {
  return Object.entries({
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
    ...pkg.dependencies,
  })
    .filter(([, range]) => range.startsWith('workspace:'))
    .map(([name]) => name)
}

/**
 * The workspace packages `pkg` depends on through `workspace:` ranges, and the
 * ones those depend on, without `pkg` itself. `members` holds the manifest of
 * each workspace package by name.
 */
export function workspaceDependencies(
  pkg: PackageJson & { name: string },
  members: ReadonlyMap<string, PackageJson>,
): string[] {
  const found = new Set([pkg.name])
  // A Set also visits what is added while it is walked.
  for (const name of found) {
    const manifest = name === pkg.name ? pkg : members.get(name)
    if (manifest === undefined) throw new Error(`${name} is not a package of this workspace`)
    for (const dependency of workspaceRanges(manifest)) found.add(dependency)
  }
  found.delete(pkg.name)
  return [...found]
}

/** The folder of each package in the workspace that holds `dir`, by name. */
function workspaceFolders(dir: string): Map<string, string> {
  const listed = JSON.parse(
    capture('pnpm', ['list', '--recursive', '--depth', '-1', '--json'], dir),
  ) as { name?: string; path: string }[]
  return new Map(listed.flatMap(({ name, path }) => (name === undefined ? [] : [[name, path]])))
}

/** The manifest in the package folder `dir`. */
function readManifest(dir: string): PackageJson & { name: string } {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson & {
    name: string
  }
}

/** Packs the package in `dir` into `out` and returns the tarball's path. */
function pack(dir: string, out: string): string {
  const packName = capture('pnpm', ['pack', '--pack-destination', out], dir)
    .trim()
    .split('\n')
    .pop()!
  return join(out, basename(packName))
}

/** Packs the workspace dependencies of `pkg` into `out`, as pnpm overrides. */
function packDependencies(
  pkg: PackageJson & { name: string },
  pkgDir: string,
  out: string,
): Record<string, string> {
  if (workspaceRanges(pkg).length === 0) return {}
  const folders = workspaceFolders(pkgDir)
  const members = new Map([...folders].map(([name, dir]) => [name, readManifest(dir)]))
  return Object.fromEntries(
    workspaceDependencies(pkg, members).map((name) => [
      name,
      `file:${pack(folders.get(name)!, out)}`,
    ]),
  )
}

/** The default `app.vue`, for a layer with no `tests/smoke/app.vue`. */
const DEFAULT_APP = '<template>\n  <div>layer smoke</div>\n</template>\n'

/**
 * Packs the layer in `dir`, builds a scratch app that extends it, and returns
 * the exit code. The scratch app is removed, unless `keep` is set.
 */
export function layerSmoke(dir: string, options: { keep?: boolean } = {}): number {
  const pkgDir = resolve(dir)
  const pkg = readManifest(pkgDir)
  const work = mkdtempSync(join(tmpdir(), 'layer-smoke-'))
  try {
    const tarball = pack(pkgDir, work)
    const overrides = packDependencies(pkg, pkgDir, work)
    const app = join(work, 'app')
    mkdirSync(app)
    writeFileSync(join(app, 'package.json'), appManifest(pkg, tarball, overrides))
    writeFileSync(join(app, 'nuxt.config.ts'), appConfig(pkg.name))
    const custom = join(pkgDir, 'tests', 'smoke', 'app.vue')
    if (existsSync(custom)) copyFileSync(custom, join(app, 'app.vue'))
    else writeFileSync(join(app, 'app.vue'), DEFAULT_APP)
    const env = { NUXT_TELEMETRY_DISABLED: '1', CI: '1' }
    console.log(`layer-smoke: installing ${pkg.name} into a scratch Nuxt app`)
    // Outside the workspace, so the app resolves the tarball as a consumer does.
    let code = stream('pnpm', ['install', '--ignore-workspace'], app, env)
    if (code !== 0) return code
    console.log('layer-smoke: nuxt build')
    code = stream('pnpm', ['exec', 'nuxt', 'build'], app, env)
    if (code === 0 && !existsSync(join(app, '.output', 'nitro.json'))) {
      console.error('layer-smoke: nuxt build exited 0 but wrote no .output/nitro.json')
      return 1
    }
    if (code === 0) console.log(`layer-smoke: ${pkg.name} built in a Nuxt app`)
    return code
  } finally {
    if (!options.keep) rmSync(work, { recursive: true, force: true })
  }
}
