// Runs the built package under Node, importing it by name as a consumer does.
// Not in `files`; the package checks copy it into a clean project.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const entry = await import('@osdlc/node-tree-vue')
assert.ok(
  entry.NodeTreePane.setup ?? entry.NodeTreePane.render,
  'NodeTreePane is a compiled component',
)
assert.equal(typeof entry.useNodeTree, 'function')
assert.equal(entry.branchKey, undefined, 'branchKey is not public')

const source = entry.defineStaticSource('smoke', entry.entriesFromPaths(['a/b.md', 'c.md']))
const page = await source.list({ item: { id: 'x' }, parent: null, cursor: null, transport: null })
assert.deepEqual(
  page.nodes.map((node) => node.address),
  ['a', 'c.md'],
)

const css = readFileSync(
  fileURLToPath(import.meta.resolve('@osdlc/node-tree-vue/style.css')),
  'utf8',
)
assert.match(css, /node-tree/, 'style.css has content')
process.stdout.write('node-tree-vue smoke: OK\n')
