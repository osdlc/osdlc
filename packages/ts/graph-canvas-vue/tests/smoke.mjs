// Runs the built package under Node. The unit tests resolve the package name to
// the source, so a broken build could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. The package checks copy it into a clean project that
// installed the tarball, so it must not import other repo files. It is not in
// `files`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const entry = await import('@osdlc/graph-canvas-vue')
const palette = await import('@osdlc/graph-canvas-vue/palette')

// The component is compiled: an object with a render or setup function.
assert.equal(typeof entry.GraphCanvas, 'object', 'GraphCanvas is exported')
assert.ok(entry.GraphCanvas.setup ?? entry.GraphCanvas.render, 'GraphCanvas is compiled')

// The palette works with no DOM: the fallback literals answer.
assert.equal(entry.surface('dark'), '#0e1116')
assert.equal(palette.surface('light'), '#f5f6f8')
assert.equal(palette.categorical('light').length, 8)
assert.equal(entry.categorical, palette.categorical)
assert.match(palette.recencyColor(0.5, 'light'), /^rgb\(/)

// The stylesheet is its own export.
const stylesheet = readFileSync(
  fileURLToPath(import.meta.resolve('@osdlc/graph-canvas-vue/style.css')),
  'utf8',
)
assert.match(stylesheet, /\.graph-canvas/)

console.log('graph-canvas-vue smoke: OK')
