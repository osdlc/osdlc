// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.

import { strict as assert } from 'node:assert'

import { chordHint, matchBinding, parseWhen, resolveChord } from '@osdlc/keybindings'
import { useKeybindings } from '@osdlc/keybindings/vue'

const press = { key: 'k', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }
const bindings = [{ chord: 'mod+k', when: '!inputFocus' }]
assert.equal(matchBinding(press, bindings), bindings[0])
assert.equal(matchBinding(press, bindings, { platform: 'windows' }), null)
assert.equal(chordHint(resolveChord({ default: 'mod+k' }, { os: 'mac' }), 'mac'), '⌘K')
assert.deepEqual([...parseWhen("a && b == 'c'").keys], ['a', 'b'])
assert.equal(typeof useKeybindings, 'function')

process.stdout.write('keybindings smoke: OK\n')
