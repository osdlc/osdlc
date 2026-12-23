import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { appConfig, appManifest } from '@osdlc/package-checks'
import { workspaceDependencies } from '../src/layer-smoke.ts'

test('the scratch app extends the layer and installs its tarball and peers', () => {
  assert.match(appConfig('@x/layer'), /extends: \["@x\/layer"\]/)
  const manifest = JSON.parse(
    appManifest(
      { name: '@x/layer', peerDependencies: { nuxt: '^4.0.0', vue: '^3.5.0' } },
      '/t/x.tgz',
    ),
  )
  assert.equal(manifest.dependencies['@x/layer'], 'file:/t/x.tgz')
  assert.equal(manifest.dependencies.nuxt, '^4.0.0')
  assert.equal(manifest.dependencies['@nuxt/ui'], 'latest')
})

test('the scratch app takes the workspace dependencies from their tarballs', () => {
  const overrides = { '@x/lib': 'file:/t/lib.tgz' }
  const manifest = JSON.parse(appManifest({ name: '@x/layer' }, '/t/x.tgz', overrides))
  assert.deepEqual(manifest.pnpm.overrides, overrides)
  assert.equal(manifest.dependencies['@x/lib'], undefined)
})

test('workspace dependencies are followed through their own, each once', () => {
  const members = new Map([
    ['@x/ui', { dependencies: { '@x/color': 'workspace:^' } }],
    // A cycle back to the layer ends the walk.
    ['@x/color', { optionalDependencies: { '@x/layer': 'workspace:^' } }],
    ['@x/pinned', {}],
  ])
  const layer = {
    name: '@x/layer',
    dependencies: { '@x/ui': 'workspace:^', '@x/color': 'workspace:^', '@x/pinned': '^1.0.0' },
    devDependencies: { '@x/tsconfig': 'workspace:^' },
    peerDependencies: { nuxt: '^4.0.0' },
  }
  assert.deepEqual(workspaceDependencies(layer, members).sort(), ['@x/color', '@x/ui'])
})

test('a workspace range that names no package of the workspace is an error', () => {
  const layer = { name: '@x/layer', dependencies: { '@x/gone': 'workspace:^' } }
  assert.throws(() => workspaceDependencies(layer, new Map()), /@x\/gone is not a package/)
})
