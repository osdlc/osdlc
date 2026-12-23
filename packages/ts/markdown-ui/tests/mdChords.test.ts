/** Pure display-hint adapters; parsing itself is ui's chords.test.ts's job. */

import { describe, expect, test } from 'vitest'
import { mdChordHint, mdChordKeys } from '../app/utils/mdChords'

describe('mdChordKeys', () => {
  test('orders tokens mod→shift→alt→key with the platform-aware meta token', () => {
    expect(mdChordKeys('mod+shift+k')).toEqual(['meta', 'shift', 'k'])
    expect(mdChordKeys('alt+mod+x')).toEqual(['meta', 'alt', 'x'])
  })

  test('bare key and alias pass through parseChord', () => {
    expect(mdChordKeys('f2')).toEqual(['f2'])
    expect(mdChordKeys('mod+left')).toEqual(['meta', 'arrowleft'])
  })

  test('absent keybinding yields no chips', () => {
    expect(mdChordKeys(undefined)).toEqual([])
    expect(mdChordKeys('')).toEqual([])
  })
})

describe('mdChordHint', () => {
  test('delegates to chordHint per platform', () => {
    expect(mdChordHint('mod+shift+k', 'mac')).toBe('⌘⇧K')
    expect(mdChordHint('mod+shift+k', 'windows')).toBe('Ctrl+Shift+K')
  })

  test('absent keybinding yields null', () => {
    expect(mdChordHint(undefined, 'mac')).toBeNull()
  })
})
