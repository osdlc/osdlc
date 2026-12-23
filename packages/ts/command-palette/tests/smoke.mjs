// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.

import { strict as assert } from 'node:assert'

import { filterGroups, matchShortcut, stepActive } from '@osdlc/command-palette'
import { useCommandPalette } from '@osdlc/command-palette/vue'
import { effectScope, ref } from 'vue'

const groups = [
  {
    items: [
      { key: 'a', label: 'Open file' },
      { key: 'b', label: 'Close file', disabled: true },
      { key: 'c', label: 'Quit' },
    ],
  },
]
assert.equal(filterGroups(groups, 'FILE')[0].items.length, 2)
assert.equal(stepActive(groups[0].items, 'a', 1), 'c')

const press = { key: 'k', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }
assert.equal(matchShortcut(press, null, [{ chord: 'mod+k' }])?.chord, 'mod+k')

effectScope().run(() => {
  const palette = useCommandPalette({ groups, open: ref(true) })
  assert.equal(palette.items.value.length, 3)
  assert.equal(palette.getInputProps().role, 'combobox')
})

process.stdout.write('command-palette smoke: OK\n')
