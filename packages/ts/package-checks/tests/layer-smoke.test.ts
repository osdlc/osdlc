import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { appConfig, appManifest, appWorkspace, workspaceDependencies } from '@osdlc/package-checks'

/** The package.json shape {@link workspaceDependencies} reads. */
type PackageJson = Parameters<typeof workspaceDependencies>[0]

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

test('the scratch app overrides each workspace dependency with its tarball', () => {
  assert.deepEqual(JSON.parse(appWorkspace({ '@x/a': '/t/a.tgz' })), {
    overrides: { '@x/a': 'file:/t/a.tgz' },
  })
  assert.deepEqual(JSON.parse(appWorkspace({})), { overrides: {} })
})

test('workspaceDependencies follows runtime workspace ranges, and only those', () => {
  const manifests: Record<string, PackageJson> = {
    '/w/a': { name: '@x/a', dependencies: { '@x/b': 'workspace:^', yaml: 'catalog:' } },
    // A cycle back to the layer and to @x/a ends.
    '/w/b': {
      name: '@x/b',
      peerDependencies: { '@x/layer': 'workspace:^', '@x/a': 'workspace:^' },
    },
    '/w/opt': { name: '@x/opt' },
  }
  const folders = new Map([
    ['@x/a', '/w/a'],
    ['@x/b', '/w/b'],
    ['@x/opt', '/w/opt'],
    ['@x/dev', '/w/dev'],
  ])
  const layer: PackageJson = {
    name: '@x/layer',
    dependencies: { '@x/a': 'workspace:^', vue: '^3.5.0' },
    optionalDependencies: { '@x/opt': 'workspace:*' },
    devDependencies: { '@x/dev': 'workspace:^' },
  }
  const found = workspaceDependencies(layer, folders, (dir) => manifests[dir]!)
  assert.deepEqual(Object.fromEntries(found), {
    '@x/a': '/w/a',
    '@x/b': '/w/b',
    '@x/opt': '/w/opt',
  })
  assert.throws(
    () => workspaceDependencies(layer, new Map(), () => ({})),
    /@x\/opt is not a package of this workspace/,
  )
})
