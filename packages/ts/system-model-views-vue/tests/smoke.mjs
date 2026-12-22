// Runs the built package under Node, importing it by name as a consumer does. The unit tests
// run on the source, so a broken build could pass them and fail on the consumer's machine.
//
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const entry = await import('@osdlc/system-model-views-vue')
for (const name of ['ModelGraph', 'EntityDetails', 'EntityOverview', 'ModuleTreemap'])
  assert.ok(entry[name].setup ?? entry[name].render, `${name} is a compiled component`)

const treemap = await import('@osdlc/system-model-views-vue/render/treemap-svg')
const root = { name: 'a', path: 'a', kind: 'dir', logic: 0, files: 0, children: [] }
assert.ok(treemap.treemapSvg(root, { width: 100, height: 50 }).startsWith('<svg'))
assert.equal(Object.keys(treemap.treemapVars('dark')).length > 0, true)

// The stylesheets and the element are files.
const file = (name) => readFileSync(fileURLToPath(import.meta.resolve(name)), 'utf8')
assert.match(file('@osdlc/system-model-views-vue/style.css'), /\.sm-/)
assert.match(file('@osdlc/system-model-views-vue/element.css'), /graph-canvas/)
// The element bundle carries the notices of the code it bundles.
const notices = readFileSync(
  fileURLToPath(
    new URL(
      './THIRD-PARTY-LICENSES.md',
      import.meta.resolve('@osdlc/system-model-views-vue/element'),
    ),
  ),
  'utf8',
)
assert.match(notices, /^## @vue\/runtime-core - /m)
assert.match(notices, /^## three - /m)
const element = await import('@osdlc/system-model-views-vue/element')
assert.equal(typeof element.defineSystemModelGraph, 'function')
element.defineSystemModelGraph() // does nothing under Node, and must not throw

process.stdout.write('system-model-views-vue smoke: OK\n')
