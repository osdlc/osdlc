import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { appConfig, appManifest } from '@osdlc/package-checks'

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
