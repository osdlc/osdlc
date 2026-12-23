import { describe, expect, test } from 'vitest'

import {
  isComposingKey,
  isTextField,
  isUnmodified,
  matchChord,
  matchShortcut,
  modifiersOf,
  stateAfterShortcut,
  type PaletteShortcut,
  type ShortcutEvent,
  type TargetLike,
} from '../src/index.ts'

const press = (key: string, extra: Partial<ShortcutEvent> = {}): ShortcutEvent => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...extra,
})

const body: TargetLike = { tagName: 'BODY', closest: () => null }
const input: TargetLike = { tagName: 'INPUT', closest: () => null }
/** The editable element of an editor whose wrapper is `.cm-editor`. */
const editor: TargetLike = {
  tagName: 'DIV',
  isContentEditable: true,
  closest: (selector) => (selector.includes('.cm-editor') ? {} : null),
}

const SHORTCUTS: PaletteShortcut<'all' | 'commands' | 'records'>[] = [
  { chord: 'mod+k', scope: 'all', toggle: true, notInside: '.cm-editor' },
  { chord: 'mod+shift+p', scope: 'commands' },
  { chord: '/', scope: 'records' },
]
const scopeOf = (event: ShortcutEvent, target: TargetLike | null = body) =>
  matchShortcut(event, target, SHORTCUTS)?.scope ?? null

describe('matchShortcut', () => {
  test('mod+k works with ⌘ or Ctrl, in a text field too, but not inside the editor', () => {
    expect(scopeOf(press('k', { metaKey: true }))).toBe('all')
    expect(scopeOf(press('K', { ctrlKey: true }), input)).toBe('all')
    expect(scopeOf(press('k', { ctrlKey: true }), editor)).toBeNull()
  })

  test('mod+shift+p needs both modifiers', () => {
    expect(scopeOf(press('P', { metaKey: true, shiftKey: true }))).toBe('commands')
    expect(scopeOf(press('p', { ctrlKey: true }))).toBeNull()
    expect(scopeOf(press('P', { shiftKey: true }))).toBeNull()
  })

  test('/ is text in a text field, and is not taken with a modifier', () => {
    expect(scopeOf(press('/'))).toBe('records')
    expect(scopeOf(press('/'), null)).toBe('records')
    expect(scopeOf(press('/'), input)).toBeNull()
    expect(scopeOf(press('/'), editor)).toBeNull()
    for (const held of ['ctrlKey', 'metaKey', 'altKey'])
      expect(scopeOf(press('/', { [held]: true }))).toBeNull()
  })

  test('inTextField overrides the default either way', () => {
    const slash = { chord: '/', inTextField: true }
    expect(matchShortcut(press('/'), input, [slash])).toBe(slash)
    const modK = { chord: 'mod+k', inTextField: false }
    expect(matchShortcut(press('k', { metaKey: true }), input, [modK])).toBeNull()
  })

  test('nothing matches during composition, on repeat, or once another handler took the key', () => {
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { defaultPrevented: true },
    ])
      expect(scopeOf(press('k', { metaKey: true, ...extra }))).toBeNull()
  })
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
    // Firefox on macOS reports ⌥ as AltGraph.
    const option = press('˚', { altKey: true, code: 'KeyK', getModifierState: altGr })
    expect(matchChord(option, 'alt+k')).toBe(true)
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

test('a toggle closes an open palette and keeps its scope; the others open on theirs', () => {
  const [modK, commands] = SHORTCUTS
  expect(stateAfterShortcut({ open: true, scope: 'records' }, modK!)).toEqual({
    open: false,
    scope: 'records',
  })
  expect(stateAfterShortcut({ open: false, scope: 'records' }, modK!)).toEqual({
    open: true,
    scope: 'all',
  })
  expect(stateAfterShortcut({ open: true, scope: 'all' }, commands!)).toEqual({
    open: true,
    scope: 'commands',
  })
  expect(stateAfterShortcut({ open: false, scope: 'all' }, { chord: 'mod+j' })).toEqual({
    open: true,
    scope: 'all',
  })
})

test('text fields are form fields, contenteditable, and anything inside one', () => {
  for (const tagName of ['INPUT', 'textarea', 'SELECT']) expect(isTextField({ tagName })).toBe(true)
  expect(isTextField(editor)).toBe(true)
  expect(isTextField({ tagName: 'SPAN', closest: () => ({}) })).toBe(true)
  expect(isTextField(body)).toBe(false)
  expect(isTextField(null)).toBe(false)
})

test('modifier and composition checks', () => {
  expect(modifiersOf(press('a', { metaKey: true }))).toEqual({
    meta: true,
    ctrl: false,
    shift: false,
    alt: false,
  })
  expect(isUnmodified(press('a'))).toBe(true)
  for (const held of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])
    expect(isUnmodified(press('a', { [held]: true }))).toBe(false)
  const presses = [{ isComposing: true }, { keyCode: 229 }, { keyCode: 13 }]
  expect(presses.map((extra) => isComposingKey(press('Enter', extra)))).toEqual([true, true, false])
})
