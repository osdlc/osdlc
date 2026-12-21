// Runs the built package under Node, importing it by name as a consumer does.
// Not in `files`; the package checks copy it into a clean project.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const core = await import('@osdlc/terminal-vue/core')
const bytes = core.encodeFrame({ seq: 7n, body: { type: 'Bell' } })
assert.equal(core.decodeFrame(bytes).seq, 7n)
assert.equal(core.isTauri(), false)

const mod = await import('@osdlc/terminal-vue/module')
assert.equal(typeof mod.createTerminalModule, 'function')

const view = await import('@osdlc/terminal-vue/view')
assert.ok(
  view.TerminalView.setup ?? view.TerminalView.render,
  'TerminalView is a compiled component',
)

for (const [name, pattern] of [
  ['style.css', /terminal-view/],
  ['tokens.css', /--terminal-background/],
]) {
  const css = readFileSync(
    fileURLToPath(import.meta.resolve(`@osdlc/terminal-vue/${name}`)),
    'utf8',
  )
  assert.match(css, pattern, `${name} has content`)
}
process.stdout.write('terminal-vue smoke: OK\n')
