/**
 * The smoke check of a Nuxt layer, run as `package-checks layer-smoke [dir]`
 * from the layer's own `smoke` script. It packs the layer the way it will be
 * published, makes a scratch Nuxt app that `extends` the tarball, installs the
 * app and runs `nuxt build`. A layer that ships source is only proved by a
 * build that reads that source from `node_modules`.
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

/** The default `app.vue`, for a layer with no `tests/smoke/app.vue`. */
const DEFAULT_APP = '<template>\n  <div>layer smoke</div>\n</template>\n'

/**
 * Packs the layer in `dir`, builds a scratch app that extends it, and returns
 * the exit code. The scratch app is removed, unless `keep` is set.
 */
export function layerSmoke(dir: string, options: { keep?: boolean } = {}): number {
  const pkgDir = resolve(dir)
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as PackageJson & {
    name: string
  }
  const work = mkdtempSync(join(tmpdir(), 'layer-smoke-'))
  try {
    const packName = capture('pnpm', ['pack', '--pack-destination', work], pkgDir)
      .trim()
      .split('\n')
      .pop()!
    const tarball = join(work, basename(packName))
    const app = join(work, 'app')
    mkdirSync(app)
    writeFileSync(join(app, 'package.json'), appManifest(pkg, tarball))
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
