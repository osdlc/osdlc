// Runs the built package under Node, importing it by name as a consumer does.
// Not in `files`; the package checks copy it into a clean project.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const entry = await import('@osdlc/panes-vue')
assert.ok(entry.PaneGroup.setup ?? entry.PaneGroup.render, 'PaneGroup is a compiled component')
const controller = entry.createPaneGroup([
  { id: 'a', mode: 'fixed', width: 100 },
  { id: 'b', mode: 'flex' },
])
assert.deepEqual(controller.order, ['a', 'b'])

const headless = await import('@osdlc/panes-vue/testing/headlessRenderer')
assert.equal(typeof headless.mountHeadless, 'function')

for (const [name, pattern] of [
  ['style.css', /pane/],
  ['tokens.css', /--pane-border/],
]) {
  const css = readFileSync(fileURLToPath(import.meta.resolve(`@osdlc/panes-vue/${name}`)), 'utf8')
  assert.match(css, pattern, `${name} has content`)
}
process.stdout.write('panes smoke: OK\n')
