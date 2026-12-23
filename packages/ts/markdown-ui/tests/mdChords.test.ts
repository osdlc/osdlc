/** Pure display-hint adapters; parsing itself is ui's chords.test.ts's job. */

import { describe, expect, test } from 'vitest'
import { mdChordHint, mdChordKeys } from '../app/utils/mdChords'

describe('mdChordKeys', () => {
  test('orders tokens as chordHint does on each platform, with the platform-aware meta token', () => {
    expect(mdChordKeys('mod+shift+k', 'windows')).toEqual(['meta', 'shift', 'k'])
    expect(mdChordKeys('alt+mod+x', 'linux')).toEqual(['meta', 'alt', 'x'])
    expect(mdChordKeys('mod+shift+alt+k', 'mac')).toEqual(['alt', 'shift', 'meta', 'k'])
    expect(mdChordHint('mod+shift+alt+k', 'mac')).toBe('⌥⇧⌘K')
    expect(mdChordKeys('mod+shift+alt+k', 'windows')).toEqual(['meta', 'alt', 'shift', 'k'])
    expect(mdChordHint('mod+shift+alt+k', 'windows')).toBe('Ctrl+Alt+Shift+K')
  })

  test('bare key and alias pass through parseChord', () => {
    expect(mdChordKeys('f2', 'mac')).toEqual(['f2'])
    expect(mdChordKeys('mod+left', 'mac')).toEqual(['meta', 'arrowleft'])
  })

  test('absent keybinding yields no chips', () => {
    expect(mdChordKeys(undefined, 'mac')).toEqual([])
    expect(mdChordKeys('', 'mac')).toEqual([])
  })
})

describe('mdChordHint', () => {
  test('delegates to chordHint per platform', () => {
    expect(mdChordHint('mod+shift+k', 'mac')).toBe('⇧⌘K')
    expect(mdChordHint('mod+shift+k', 'windows')).toBe('Ctrl+Shift+K')
  })

  test('absent keybinding yields null', () => {
    expect(mdChordHint(undefined, 'mac')).toBeNull()
  })
})
