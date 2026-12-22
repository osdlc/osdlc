// Composables and the headless entry. The appearance defaults need a Nuxt app only for state, and
// the chord helpers need no Nuxt at all.
import { expect, test } from 'vitest'

import { DS_APPEARANCE_DEFAULTS } from '@osdlc/ui/app/composables/useAppearance'
import { matchChord, parseChord } from '@osdlc/ui/src/index.ts'

test('the default theme is the one that sets no data-theme', () => {
  expect(DS_APPEARANCE_DEFAULTS.theme).toBe('default')
})

test('a chord parses and matches a key event', () => {
  expect(parseChord('mod+shift+n')).toMatchObject({ key: 'n', mod: true, shift: true })
  const event = new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true })
  expect(matchChord(event, 'mod+shift+n', 'linux')).toBe(true)
})
