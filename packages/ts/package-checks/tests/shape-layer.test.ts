import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { test } from 'vitest'

import { OSDLC, readConfig, shapeTs } from '@osdlc/package-checks'

const FIXTURE = new URL('./fixtures/nuxt-layer/', import.meta.url)
const pkg = JSON.parse(
  readFileSync(new URL('package.json', FIXTURE), 'utf8'),
) as shapeTs.PackageJson
const rootFiles = ['nuxt.config.ts', 'package.json', 'README.md', 'app/components/FixtureMark.vue']
const packed = [...rootFiles]

test('the fixture layer has no manifest or tarball problem', () => {
  assert.deepEqual(shapeTs.layerManifestProblems(pkg, rootFiles), [])
  assert.deepEqual(shapeTs.layerScriptProblems(pkg), [])
  assert.deepEqual(shapeTs.layerPackedProblems(packed), [])
  assert.deepEqual(shapeTs.layerShapeProblems({ pkg, packedFiles: packed, tsconfigs: {} }), [])
})

test('a layer needs main, no exports, and the three peers', () => {
  const bad = {
    ...pkg,
    main: './dist/index.js',
    exports: { '.': './dist/index.js' },
    peerDependencies: { vue: '^3.5.0' },
    dependencies: { nuxt: '^4.0.0' },
  }
  const problems = shapeTs.layerManifestProblems(bad, rootFiles).join('\n')
  assert.match(problems, /set "main": ".\/nuxt.config.ts"/)
  assert.match(problems, /exports is set/)
  assert.match(problems, /peerDependencies.nuxt is missing/)
  assert.match(problems, /peerDependencies.@nuxt\/ui is missing/)
  assert.match(problems, /dependencies.nuxt is set/)
  assert.doesNotMatch(problems, /peerDependencies.vue/)
})

const { files: _files, ...withoutFiles } = pkg

test('a layer needs a files allow-list that lists nuxt.config.ts, and the file itself', () => {
  assert.match(shapeTs.layerManifestProblems(withoutFiles, rootFiles).join(), /files is missing/)
  assert.match(
    shapeTs.layerManifestProblems({ ...pkg, files: ['.'] }, rootFiles).join(),
    /lists everything/,
  )
  assert.match(
    shapeTs.layerManifestProblems({ ...pkg, files: ['app/'] }, rootFiles).join(),
    /files does not list nuxt.config.ts/,
  )
  assert.deepEqual(
    shapeTs.layerManifestProblems({ ...pkg, files: ['./nuxt.config.ts'] }, rootFiles),
    [],
  )
  assert.match(
    shapeTs.layerManifestProblems(pkg, ['package.json']).join(),
    /nuxt.config.ts is missing at the package root/,
  )
})

test('a layer needs the layer smoke script', () => {
  assert.match(
    shapeTs.layerScriptProblems({ scripts: { smoke: 'node tests/smoke.mjs' } }).join(),
    /package-checks layer-smoke/,
  )
})

test('the tarball carries no tests, stories or maps, and needs no dist', () => {
  const problems = shapeTs.layerPackedProblems([
    'nuxt.config.ts',
    'app/components/A.vue',
    'tests/a.test.ts',
    'app/components/A.stories.vue',
    'app/composables/b.spec.ts',
    'stories/x.ts',
    'app/b.ts.map',
  ])
  assert.equal(problems.length, 5)
  assert.deepEqual(shapeTs.layerPackedProblems(['app/x.vue']), [
    'the tarball has no nuxt.config.ts',
  ])
})

test('a folder named tests or stories deeper in a layer still ships', () => {
  assert.deepEqual(
    shapeTs.layerPackedProblems([
      'nuxt.config.ts',
      'app/pages/test/index.vue',
      'app/components/stories/StoryCard.vue',
    ]),
    [],
  )
  assert.equal(shapeTs.layerPackedProblems(['nuxt.config.ts', 'app/__tests__/a.ts']).length, 1)
})

test('a named layer takes the layer rules, the others keep the library rules', () => {
  const input = {
    pkg: { ...pkg, scripts: { smoke: 'package-checks layer-smoke' } },
    files: rootFiles,
    tsconfigs: {},
    readme: '',
    changelog: null,
    gitignore: null,
    catalog: {},
    engines: {},
  }
  const layer = shapeTs
    .conventionProblems({ ...input, dir: 'l', settings: { ...OSDLC, nuxtLayers: ['l'] } })
    .join('\n')
  assert.doesNotMatch(layer, /src\/|examples\/|typecheck|tests\/smoke.mjs/)
  const lib = shapeTs.conventionProblems({ ...input, dir: 'l' }).join('\n')
  assert.match(lib, /src\/ has no TypeScript source/)
})

test('nuxtLayers is a setting: a list of strings', () => {
  assert.deepEqual(readConfig({ nuxtLayers: ['ui'] }).nuxtLayers, ['ui'])
  assert.deepEqual(OSDLC.nuxtLayers, [])
  assert.throws(() => readConfig({ nuxtLayers: 'ui' }), /nuxtLayers has the wrong type/)
})

void fileURLToPath
