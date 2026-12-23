import { describe, expect, test } from 'vitest'

import { chordHint, chordIdentity, isAppChord, matchChord, parseChord } from '../src/index.ts'
import { press } from './press.ts'

const NONE = { mod: false, meta: false, ctrl: false, shift: false, alt: false }

describe('parseChord', () => {
  test('gives the modifiers and the key, in any order and case', () => {
    expect(parseChord('mod+shift+n')).toEqual({ ...NONE, mod: true, shift: true, key: 'n' })
    expect(parseChord('Shift + MOD + N')).toEqual(parseChord('mod+shift+n'))
    expect(parseChord('ctrl+`')).toEqual({ ...NONE, ctrl: true, key: '`' })
    expect(parseChord('f2')).toEqual({ ...NONE, key: 'f2' })
  })

  test('short names become the names KeyboardEvent.key uses', () => {
    const keys = ['left', 'esc', 'space', 'plus'].map((chord) => parseChord(chord).key)
    expect(keys).toEqual(['arrowleft', 'escape', ' ', '+'])
  })

  test('throws unless the chord names one key', () => {
    for (const chord of ['', 'mod', 'mod+', 'a+b', 'cmd+k'])
      expect(() => parseChord(chord)).toThrow('exactly one key')
  })

  test('a key named like an object method is only a key', () => {
    expect(parseChord('constructor').key).toBe('constructor')
  })
})

test('chordIdentity gives one spelling per chord', () => {
  expect(chordIdentity('shift+mod+k')).toBe('mod+shift+k')
  expect(chordIdentity('left')).toBe(chordIdentity('ArrowLeft'))
  expect(chordIdentity('mod+k')).not.toBe(chordIdentity('ctrl+k'))
})

describe('matchChord', () => {
  test('mod follows the platform', () => {
    const meta = press('k', { metaKey: true })
    const ctrl = press('k', { ctrlKey: true })
    expect([matchChord(meta, 'mod+k', 'mac'), matchChord(ctrl, 'mod+k', 'mac')]).toEqual([
      true,
      false,
    ])
    expect([matchChord(meta, 'mod+k', 'other'), matchChord(ctrl, 'mod+k', 'other')]).toEqual([
      false,
      true,
    ])
  })

  test('a literal ctrl is Ctrl only', () => {
    expect(matchChord(press('L', { ctrlKey: true, shiftKey: true }), 'ctrl+shift+l')).toBe(true)
    expect(matchChord(press('L', { metaKey: true, shiftKey: true }), 'ctrl+shift+l')).toBe(false)
  })

  test('a modifier named beside mod must be held too', () => {
    const meta = press('k', { metaKey: true })
    const ctrl = press('k', { ctrlKey: true })
    const both = press('k', { metaKey: true, ctrlKey: true })
    const matches = (chord: string) => [meta, ctrl, both].map((event) => matchChord(event, chord))
    expect(matches('mod+k')).toEqual([true, true, false])
    expect(matches('mod+ctrl+k')).toEqual([false, true, true])
    expect(matches('mod+meta+k')).toEqual([true, false, true])
  })

  test('on a layout without Latin letters, a letter is its physical key', () => {
    const cyrillic = press('л', { ctrlKey: true, code: 'KeyK' })
    expect(matchChord(cyrillic, 'mod+k')).toBe(true)
    expect(matchChord(cyrillic, 'mod+j')).toBe(false)
    const shifted = press('З', { ctrlKey: true, shiftKey: true, code: 'KeyP' })
    expect(matchChord(shifted, 'mod+shift+p')).toBe(true)
    expect(matchChord(shifted, 'mod+p')).toBe(false)
  })

  test('on a layout without Latin letters, a symbol is its physical key, unless it types one', () => {
    expect(matchChord(press('х', { ctrlKey: true, code: 'BracketLeft' }), 'mod+[')).toBe(true)
    expect(matchChord(press('.', { ctrlKey: true, code: 'Slash' }), 'mod+/')).toBe(false)
    expect(matchChord(press('.', { ctrlKey: true, code: 'Slash' }), 'mod+.')).toBe(true)
  })

  test('the Arabic B key types two characters, and is still B', () => {
    expect(matchChord(press('لا', { ctrlKey: true, code: 'KeyB' }), 'mod+b')).toBe(true)
  })

  test('on a Latin layout, another character on a letter key is not that letter', () => {
    // Turkish ı on I, and é on W and ’ on N of the French BÉPO layout.
    expect(matchChord(press('ı', { ctrlKey: true, code: 'KeyI' }), 'mod+i')).toBe(false)
    expect(matchChord(press('é', { ctrlKey: true, code: 'KeyW' }), 'mod+w')).toBe(false)
    expect(matchChord(press('’', { ctrlKey: true, code: 'KeyN' }), 'mod+n')).toBe(false)
  })

  test('a letter chord without shift refuses shift', () => {
    expect(matchChord(press('K', { metaKey: true, shiftKey: true }), 'mod+k')).toBe(false)
  })

  test('a symbol matches when the layout needs Shift to type it', () => {
    expect(matchChord(press('/', { shiftKey: true, code: 'Digit7' }), '/')).toBe(true)
  })

  test('a shifted symbol or digit matches by its physical key', () => {
    const held = { metaKey: true, shiftKey: true }
    expect(matchChord(press('{', { ...held, code: 'BracketLeft' }), 'mod+shift+[')).toBe(true)
    expect(matchChord(press('!', { ...held, code: 'Digit1' }), 'mod+shift+1')).toBe(true)
    expect(matchChord(press('!', { ...held, code: 'Digit2' }), 'mod+shift+1')).toBe(false)
  })

  test('an alt chord matches by its physical key, since ⌥ changes the character on macOS', () => {
    expect(matchChord(press('˚', { altKey: true, code: 'KeyK' }), 'alt+k')).toBe(true)
    expect(matchChord(press('¡', { altKey: true, code: 'Digit1' }), 'alt+1')).toBe(true)
    const shifted = { altKey: true, shiftKey: true, code: 'KeyK' }
    expect(matchChord(press('', shifted), 'alt+k')).toBe(false)
    expect(matchChord(press('', shifted), 'alt+shift+k')).toBe(true)
    expect(matchChord(press('˚', { altKey: true, code: 'KeyK' }), 'alt+left')).toBe(false)
  })

  test('a letter the layout moved is itself, not the key it sits on', () => {
    const azerty = press('a', { altKey: true, code: 'KeyQ' })
    expect(matchChord(azerty, 'alt+a')).toBe(true)
    expect(matchChord(azerty, 'alt+q')).toBe(false)
  })

  test('a character typed with AltGr, reported as Ctrl+Alt, is not a chord', () => {
    const altGr = (key: string) => key === 'AltGraph'
    const euro = press('€', { ctrlKey: true, altKey: true, code: 'KeyE' })
    expect(matchChord(euro, 'mod+alt+e')).toBe(true)
    expect(matchChord({ ...euro, getModifierState: altGr }, 'mod+alt+e')).toBe(false)
    // German types [ with AltGr+8, which is also what the chord names.
    const bracket = press('[', { ctrlKey: true, altKey: true, code: 'Digit8' })
    expect(matchChord({ ...bracket, getModifierState: altGr }, 'mod+alt+[')).toBe(false)
    // The dead ~ on a Spanish layout.
    const dead = press('Dead', { ctrlKey: true, altKey: true, code: 'Digit4' })
    expect(matchChord({ ...dead, getModifierState: altGr }, 'mod+alt+4')).toBe(false)
    // A named key types nothing.
    const arrow = press('ArrowLeft', { ctrlKey: true, altKey: true, getModifierState: altGr })
    expect(matchChord(arrow, 'mod+alt+left')).toBe(true)
    // Firefox on macOS reports ⌥ as AltGraph.
    const option = press('˚', { altKey: true, code: 'KeyK', getModifierState: altGr })
    expect(matchChord(option, 'alt+k')).toBe(true)
    const controlOption = { ...option, ctrlKey: true }
    expect(matchChord(controlOption, 'ctrl+alt+k', 'mac')).toBe(true)
    expect(matchChord(controlOption, 'ctrl+alt+k', 'windows')).toBe(false)
  })

  test('keys have short names', () => {
    expect(matchChord(press('ArrowLeft', { altKey: true }), 'alt+left')).toBe(true)
    expect(matchChord(press(' ', { ctrlKey: true }), 'ctrl+space')).toBe(true)
    expect(matchChord(press('+', { ctrlKey: true, shiftKey: true }), 'mod+plus')).toBe(true)
    expect(matchChord(press(' ', { shiftKey: true }), 'space')).toBe(false)
  })

  test('an event without a key matches nothing', () => {
    const autofill = { ...press('x'), key: undefined as unknown as string }
    expect(matchChord(autofill, 'x')).toBe(false)
  })

  test('a chord that does not name one key throws', () => {
    for (const chord of ['', 'mod', 'mod+', 'a+b'])
      expect(() => matchChord(press('a'), chord)).toThrow('exactly one key')
  })
})

describe('matchChord on each platform', () => {
  test('mod is ⌘ on macOS and Ctrl on the others, with nothing else held', () => {
    const meta = press('n', { metaKey: true })
    const ctrl = press('n', { ctrlKey: true })
    const both = press('n', { metaKey: true, ctrlKey: true })
    const matches = (platform: Parameters<typeof matchChord>[2]) =>
      [meta, ctrl, both].map((event) => matchChord(event, 'mod+n', platform))
    expect(matches('mac')).toEqual([true, false, false])
    for (const platform of ['windows', 'linux', 'other'] as const)
      expect(matches(platform)).toEqual([false, true, false])
  })

  test('a literal ctrl or meta is that key on every platform', () => {
    for (const platform of ['mac', 'windows', 'any'] as const) {
      expect(matchChord(press('`', { ctrlKey: true }), 'ctrl+`', platform)).toBe(true)
      expect(matchChord(press('`', { metaKey: true }), 'ctrl+`', platform)).toBe(false)
      expect(matchChord(press('k', { metaKey: true }), 'meta+k', platform)).toBe(true)
      expect(matchChord(press('k', { ctrlKey: true }), 'meta+k', platform)).toBe(false)
    }
  })

  test('an unshifted symbol does not match another character on its physical key', () => {
    // On a German layout the Slash key types `-`, and BracketLeft types `ü`.
    expect(matchChord(press('-', { metaKey: true, code: 'Slash' }), 'mod+/', 'mac')).toBe(false)
    expect(matchChord(press('ü', { code: 'BracketLeft' }), '[')).toBe(false)
  })
})

test('isAppChord: a command even in a text field', () => {
  for (const chord of ['mod+k', 'meta+k', 'ctrl+`', 'ctrl+1', 'mod+enter', 'mod+alt+c'])
    expect([chord, isAppChord(chord)]).toEqual([chord, true])
  // Text, macOS line editing, and the editing chords of every text field.
  for (const chord of [
    '/',
    'f2',
    'alt+k',
    'ctrl+e',
    'mod+c',
    'mod+shift+z',
    'mod+left',
    'ctrl+left',
  ])
    expect([chord, isAppChord(chord)]).toEqual([chord, false])
})

describe('chordHint', () => {
  test('macOS joins glyphs, the others join words', () => {
    expect(chordHint('mod+shift+n', 'mac')).toBe('⌘⇧N')
    expect(chordHint('alt+ctrl+k', 'mac')).toBe('⌃⌥K')
    expect(chordHint('mod+shift+n', 'windows')).toBe('Ctrl+Shift+N')
    expect(chordHint('ctrl+alt+`', 'linux')).toBe('Ctrl+Alt+`')
  })

  test('named keys are glyphs or words', () => {
    expect(chordHint('mod+left', 'mac')).toBe('⌘←')
    expect(chordHint('mod+left', 'windows')).toBe('Ctrl+Left')
    expect(chordHint('esc', 'mac')).toBe('⎋')
    expect(chordHint('esc', 'windows')).toBe('Esc')
    expect(chordHint('mod+plus', 'windows')).toBe('Ctrl+Plus')
  })

  test('↩ on macOS is the text form, not the emoji', () => {
    expect(chordHint('mod+enter', 'mac')).toBe('⌘\u21A9\uFE0E')
  })

  test('meta has the name each system gives it', () => {
    const hints = (['mac', 'windows', 'linux'] as const).map((os) => chordHint('meta+k', os))
    expect(hints).toEqual(['⌘K', 'Win+K', 'Super+K'])
    expect(chordHint('mod+meta+k', 'mac')).toBe('⌘K')
  })
})
