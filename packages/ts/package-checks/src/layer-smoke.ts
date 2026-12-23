/**
 * The smoke check of a Nuxt layer, run as `package-checks layer-smoke [dir]`
 * from the layer's own `smoke` script. It packs the layer the way it will be
 * published, makes a scratch Nuxt app that `extends` the tarball, installs the
 * app and runs `nuxt build`. A layer that ships source is only proved by a
 * build that reads that source from `node_modules`.
 *
 * The layer's workspace dependencies, and theirs, are packed too, and the app
 * maps each to its tarball with pnpm `overrides`, as `package-checks ts` does.
 * A release bumps a layer and its dependencies together, so their new versions
 * are not on npm yet when this check runs. Build them first.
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

/** The `package.json` of the scratch app: the layer's tarball and its peers. */
export function appManifest(pkg: PackageJson & { name: string }, tarball: string): string {
  const peers = Object.fromEntries(
    LAYER_PEERS.map((name) => [name, pkg.peerDependencies?.[name] ?? 'latest']),
  )
  return JSON.stringify(
    {
      name: 'layer-smoke-app',
      private: true,
      type: 'module',
      dependencies: { ...peers, [pkg.name]: `file:${tarball}` },
    },
    null,
    2,
  )
}

/**
 * The `pnpm-workspace.yaml` of the scratch app: each workspace dependency of
 * the layer, by name, from its tarball. JSON is YAML, so it needs no writer.
 */
export function appWorkspace(tarballs: Record<string, string>): string {
  const overrides = Object.fromEntries(
    Object.entries(tarballs).map(([name, tarball]) => [name, `file:${tarball}`]),
  )
  return `${JSON.stringify({ overrides }, null, 2)}\n`
}

/** The names `pkg` depends on through a `workspace:` range, leaving out its `devDependencies`. */
function workspaceNames(pkg: PackageJson): string[] {
  const ranges = { ...pkg.peerDependencies, ...pkg.optionalDependencies, ...pkg.dependencies }
  return Object.keys(ranges).filter((name) => ranges[name]!.startsWith('workspace:'))
}

/**
 * The folder of each workspace package that `pkg` needs at run time, by name:
 * its workspace dependencies, theirs, and so on. `folders` has the folder of
 * every workspace package, and `read` reads the package.json in a folder.
 */
export function workspaceDependencies(
  pkg: PackageJson,
  folders: ReadonlyMap<string, string>,
  read: (dir: string) => PackageJson,
): Map<string, string> {
  const found = new Map<string, string>()
  const queue = workspaceNames(pkg)
  for (const name of queue) {
    if (found.has(name) || name === pkg.name) continue
    const dir = folders.get(name)
    if (dir === undefined) throw new Error(`${name} is not a package of this workspace`)
    found.set(name, dir)
    queue.push(...workspaceNames(read(dir)))
  }
  return found
}

/** The folder of every package in the pnpm workspace around `dir`, by name. */
function workspaceFolders(dir: string): Map<string, string> {
  const packages = JSON.parse(
    capture('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], dir),
  ) as { name?: string; path: string }[]
  return new Map(packages.flatMap((p) => (p.name === undefined ? [] : [[p.name, p.path]])))
}

const readManifest = (dir: string): PackageJson =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson

/** Packs the package in `dir` into `into`, and returns the tarball's path. */
function pack(dir: string, into: string): string {
  const out = capture('pnpm', ['pack', '--pack-destination', into], dir)
  return join(into, basename(out.trim().split('\n').pop()!))
}

/** The default `app.vue`, for a layer with no `tests/smoke/app.vue`. */
const DEFAULT_APP = '<template>\n  <div>layer smoke</div>\n</template>\n'

/**
 * Packs the layer in `dir`, builds a scratch app that extends it, and returns
 * the exit code. The scratch app is removed, unless `keep` is set.
 */
export function layerSmoke(dir: string, options: { keep?: boolean } = {}): number {
  const pkgDir = resolve(dir)
  const pkg = readManifest(pkgDir) as PackageJson & { name: string }
  const work = mkdtempSync(join(tmpdir(), 'layer-smoke-'))
  try {
    const tarball = pack(pkgDir, work)
    // A layer with no workspace dependency may be outside any workspace.
    const siblings =
      workspaceNames(pkg).length === 0
        ? new Map<string, string>()
        : workspaceDependencies(pkg, workspaceFolders(pkgDir), readManifest)
    const tarballs = Object.fromEntries([...siblings].map(([name, d]) => [name, pack(d, work)]))
    const app = join(work, 'app')
    mkdirSync(app)
    writeFileSync(join(app, 'package.json'), appManifest(pkg, tarball))
    writeFileSync(join(app, 'pnpm-workspace.yaml'), appWorkspace(tarballs))
    writeFileSync(join(app, 'nuxt.config.ts'), appConfig(pkg.name))
    const custom = join(pkgDir, 'tests', 'smoke', 'app.vue')
    if (existsSync(custom)) copyFileSync(custom, join(app, 'app.vue'))
    else writeFileSync(join(app, 'app.vue'), DEFAULT_APP)
    const env = { NUXT_TELEMETRY_DISABLED: '1', CI: '1' }
    console.log(`layer-smoke: installing ${pkg.name} into a scratch Nuxt app`)
    for (const name of siblings.keys()) console.log(`layer-smoke: ${name} from its local tarball`)
    // The app is outside this workspace and its pnpm-workspace.yaml makes it a workspace of its own,
    // so it resolves the tarball as a consumer does. pnpm would not read the overrides in that file
    // with --ignore-workspace.
    let code = stream('pnpm', ['install'], app, env)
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
