import { describe, expect, test } from 'vitest'
import {
  chordFromEvent,
  chordHint,
  isAppChord,
  isValidChord,
  matchChord,
  parseChord,
} from '../app/utils/chords'

// Plain objects shaped like the `KeyboardEvent`/`EventTarget` fields
// `matchChord` reads, not real DOM globals: the helper must also work where
// none exist.
interface FakeTarget {
  tagName: string
  isContentEditable: boolean
  // Present only on the ARIA-role fixtures; the guard calls it optionally, so
  // the plain fixtures below deliberately omit it.
  getAttribute?: (name: string) => string | null
}

function fakeInput(): FakeTarget {
  return { tagName: 'INPUT', isContentEditable: false }
}

function fakeTextarea(): FakeTarget {
  return { tagName: 'TEXTAREA', isContentEditable: false }
}

function fakeContentEditableDiv(): FakeTarget {
  return { tagName: 'DIV', isContentEditable: true }
}

function fakePlainDiv(): FakeTarget {
  return { tagName: 'DIV', isContentEditable: false }
}

function fakeSelect(): FakeTarget {
  return { tagName: 'SELECT', isContentEditable: false }
}

function fakeRoleTextbox(): FakeTarget {
  return {
    tagName: 'DIV',
    isContentEditable: false,
    getAttribute: (name) => (name === 'role' ? 'textbox' : null),
  }
}

function keydown(init: {
  key: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  modifierAltGraph?: boolean
  target?: FakeTarget
}): KeyboardEvent {
  return {
    key: init.key,
    code: init.code ?? '',
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    getModifierState: (name: string) => name === 'AltGraph' && (init.modifierAltGraph ?? false),
    target: init.target ?? fakePlainDiv(),
  } as unknown as KeyboardEvent
}

describe('parseChord', () => {
  test('parses a single-modifier chord', () => {
    expect(parseChord('mod+n')).toEqual({ mod: true, shift: false, alt: false, key: 'n' })
  })

  test('parses a multi-modifier chord', () => {
    expect(parseChord('mod+shift+n')).toEqual({ mod: true, shift: true, alt: false, key: 'n' })
  })

  test('parses alt + key with no other modifiers', () => {
    expect(parseChord('alt+k')).toEqual({ mod: false, shift: false, alt: true, key: 'k' })
  })

  test('lowercases tokens', () => {
    expect(parseChord('MOD+SHIFT+S')).toEqual({ mod: true, shift: true, alt: false, key: 's' })
  })

  // `'left'` is how a person spells the key; `'arrowleft'` is what
  // `KeyboardEvent.key` reports. Without the alias the chord matches nothing.
  test('resolves aliases to the names KeyboardEvent.key uses', () => {
    expect(parseChord('mod+shift+left')).toEqual({
      mod: true,
      shift: true,
      alt: false,
      key: 'arrowleft',
    })
    expect(parseChord('esc')).toEqual({ mod: false, shift: false, alt: false, key: 'escape' })
    expect(parseChord('space')).toEqual({ mod: false, shift: false, alt: false, key: ' ' })
  })

  test('leaves an unaliased key alone', () => {
    expect(parseChord('f2')).toEqual({ mod: false, shift: false, alt: false, key: 'f2' })
  })
})

describe('the plus key', () => {
  test('is a last + after another +, or alone', () => {
    expect(parseChord('mod++')).toEqual({ mod: true, shift: false, alt: false, key: '+' })
    expect(parseChord('mod+shift++').key).toBe('+')
    expect(parseChord('+').key).toBe('+')
    expect(parseChord('mod+').key).toBe('')
  })

  test('matches and shows', () => {
    const plus = keydown({ key: '+', code: 'Equal', metaKey: true, shiftKey: true })
    expect(matchChord(plus, 'mod+shift++', 'mac')).toBe(true)
    expect(matchChord(plus, 'mod++', 'mac')).toBe(true)
    expect(chordHint('mod++', 'mac')).toBe('⌘+')
    expect(chordHint('mod++', 'windows')).toBe('Ctrl++')
  })
})

describe('an alt chord', () => {
  test('matches the physical key on mac, where Option changes what is typed', () => {
    const option = (key: string, code: string, init = {}) =>
      keydown({ key, code, altKey: true, ...init })
    expect(matchChord(option('˚', 'KeyK'), 'alt+k', 'mac')).toBe(true)
    expect(matchChord(option('Dead', 'KeyE'), 'alt+e', 'mac')).toBe(true)
    expect(matchChord(option('¡', 'Digit1'), 'alt+1', 'mac')).toBe(true)
    expect(matchChord(option('“', 'BracketLeft'), 'alt+[', 'mac')).toBe(true)
    // Option+Space types a no-break space.
    expect(matchChord(option('\u00a0', 'Space'), 'alt+space', 'mac')).toBe(true)
    expect(matchChord(option('ç', 'KeyC', { metaKey: true }), 'mod+alt+c', 'mac')).toBe(true)
    expect(matchChord(option('Ç', 'KeyC', { shiftKey: true }), 'shift+alt+c', 'mac')).toBe(true)
    expect(matchChord(option('∆', 'KeyJ'), 'alt+k', 'mac')).toBe(false)
    expect(matchChord(option('˚', 'KeyK'), 'mod+alt+k', 'mac')).toBe(false)
  })

  test('goes by the letter typed when the press still typed one', () => {
    // The A key of a French keyboard, held with Command and Option.
    const a = keydown({ key: 'a', code: 'KeyQ', altKey: true, metaKey: true })
    expect(matchChord(a, 'mod+alt+a', 'mac')).toBe(true)
    expect(matchChord(a, 'mod+alt+q', 'mac')).toBe(false)
  })

  test('off mac it matches Alt, and not a letter typed with AltGr', () => {
    expect(matchChord(keydown({ key: 'k', code: 'KeyK', altKey: true }), 'alt+k', 'linux')).toBe(
      true,
    )
    // AltGr+L of a Polish keyboard: Linux reports AltGraph alone, Windows can add Control and Alt.
    const typed = { key: 'ł', code: 'KeyL', modifierAltGraph: true }
    const withCtrlAlt = keydown({ ...typed, ctrlKey: true, altKey: true })
    expect(matchChord(keydown(typed), 'alt+l', 'linux')).toBe(false)
    expect(matchChord(withCtrlAlt, 'alt+l', 'windows')).toBe(false)
    expect(matchChord(withCtrlAlt, 'mod+alt+l', 'windows')).toBe(false)
    expect(matchChord(withCtrlAlt, 'mod+alt+l', 'linux')).toBe(false)
    // German AltGr+Q types `@`, so the modifiers that typed it do not count.
    const at = { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true }
    expect(matchChord(keydown({ ...at, modifierAltGraph: true }), '@', 'windows')).toBe(true)
    expect(matchChord(keydown(at), '@', 'windows')).toBe(false)
  })
})

describe('matchChord', () => {
  test('matches mod+n on mac via metaKey', () => {
    const e = keydown({ key: 'n', metaKey: true })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(true)
  })

  test('matches mod+n on windows via ctrlKey', () => {
    const e = keydown({ key: 'n', ctrlKey: true })
    expect(matchChord(e, 'mod+n', 'windows')).toBe(true)
  })

  test('does NOT match on mac when ctrlKey is pressed instead of metaKey', () => {
    const e = keydown({ key: 'n', ctrlKey: true })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  test('does NOT match on windows when metaKey is pressed instead of ctrlKey', () => {
    const e = keydown({ key: 'n', metaKey: true })
    expect(matchChord(e, 'mod+n', 'windows')).toBe(false)
  })

  test('does NOT match when the wrong cross-platform modifier is ALSO pressed on mac', () => {
    // metaKey satisfies 'mod' on mac, but ctrlKey is also down — over-match guard.
    const e = keydown({ key: 'n', metaKey: true, ctrlKey: true })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  test('does NOT match when the wrong cross-platform modifier is ALSO pressed on windows', () => {
    const e = keydown({ key: 'n', ctrlKey: true, metaKey: true })
    expect(matchChord(e, 'mod+n', 'windows')).toBe(false)
  })

  test('requires exact shift/alt match', () => {
    const withShift = keydown({ key: 'n', metaKey: true, shiftKey: true })
    expect(matchChord(withShift, 'mod+n', 'mac')).toBe(false)
    expect(matchChord(withShift, 'mod+shift+n', 'mac')).toBe(true)
  })

  test('skips when target is an input element', () => {
    const e = keydown({ key: 'n', metaKey: true, target: fakeInput() })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  test('skips when target is a textarea element', () => {
    const e = keydown({ key: 'n', metaKey: true, target: fakeTextarea() })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  test('skips when target is contenteditable', () => {
    const e = keydown({ key: 'n', metaKey: true, target: fakeContentEditableDiv() })
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  // A native select consumes bare letter keys to jump between options, so a
  // bare chord (`f2` — notes' rename) over one takes a keystroke it was using.
  test('skips when target is a select', () => {
    const e = keydown({ key: 'F2', target: fakeSelect() })
    expect(matchChord(e, 'f2', 'mac')).toBe(false)
  })

  test('skips when target carries role=textbox', () => {
    const e = keydown({ key: 'F2', target: fakeRoleTextbox() })
    expect(matchChord(e, 'f2', 'mac')).toBe(false)
  })

  // `e.target` retargets a node inside a shadow root to its host, so the guard
  // has to read the composed path or a web component's input would slip it.
  test('reads the composed path, so a shadow-DOM input does not slip the guard', () => {
    const base = keydown({ key: 'n', metaKey: true, target: fakePlainDiv() })
    const e = { ...base, composedPath: () => [fakeInput()] } as unknown as KeyboardEvent
    expect(matchChord(e, 'mod+n', 'mac')).toBe(false)
  })

  test('still matches when the composed path leads somewhere harmless', () => {
    const base = keydown({ key: 'n', metaKey: true, target: fakePlainDiv() })
    const e = { ...base, composedPath: () => [fakePlainDiv()] } as unknown as KeyboardEvent
    expect(matchChord(e, 'mod+n', 'mac')).toBe(true)
  })

  test('matches an aliased arrow against the ArrowLeft the event reports', () => {
    const e = keydown({ key: 'ArrowLeft', metaKey: true, shiftKey: true })
    expect(matchChord(e, 'mod+shift+left', 'mac')).toBe(true)
    expect(matchChord(e, 'mod+shift+arrowleft', 'mac')).toBe(true)
  })

  test('a shifted punctuation chord matches the physical key', () => {
    const e = keydown({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true })
    expect(matchChord(e, 'mod+shift+]', 'mac')).toBe(true)
  })

  // German QWERTZ: the `Slash` key types `-`, and `BracketLeft` types `ü`.
  test('an unshifted chord does not match another character on the same physical key', () => {
    expect(matchChord(keydown({ key: '-', code: 'Slash', metaKey: true }), 'mod+/', 'mac')).toBe(
      false,
    )
    expect(matchChord(keydown({ key: 'ü', code: 'BracketLeft' }), '[', 'mac')).toBe(false)
  })
})

// What TanStack Hotkeys' matcher adds: these presses reached no chord before.
describe('matchChord on other keyboard layouts', () => {
  test('a letter chord matches the physical key on a layout without Latin letters', () => {
    const e = keydown({ key: 'л', code: 'KeyK', ctrlKey: true })
    expect(matchChord(e, 'mod+k', 'windows')).toBe(true)
    expect(matchChord(e, 'mod+j', 'windows')).toBe(false)
  })

  test('a symbol chord matches when the layout needs Shift to type it', () => {
    // German types `/` with Shift+7.
    const e = keydown({ key: '/', code: 'Digit7', shiftKey: true })
    expect(matchChord(e, '/', 'windows')).toBe(true)
  })

  test('a digit chord matches with or without the Shift that AZERTY needs for a digit', () => {
    const plain = keydown({ key: '&', code: 'Digit1', ctrlKey: true })
    const shifted = keydown({ key: '1', code: 'Digit1', ctrlKey: true, shiftKey: true })
    expect(matchChord(plain, 'mod+1', 'windows')).toBe(true)
    expect(matchChord(shifted, 'mod+1', 'windows')).toBe(true)
  })

  test('a named key outside the table, and a letter with no one-letter uppercase form', () => {
    expect(matchChord(keydown({ key: 'ContextMenu' }), 'contextmenu', 'windows')).toBe(true)
    expect(matchChord(keydown({ key: 'PrintScreen' }), 'contextmenu', 'windows')).toBe(false)
    expect(matchChord(keydown({ key: 'ß', ctrlKey: true }), 'mod+ß', 'windows')).toBe(true)
    expect(chordHint('mod+ß', 'windows')).toBe('Ctrl+ß')
  })

  test('nothing matches while an input method is composing', () => {
    const e = keydown({ key: 'k', code: 'KeyK', ctrlKey: true })
    expect(matchChord(e, 'mod+k', 'windows')).toBe(true)
    expect(matchChord({ ...e, isComposing: true }, 'mod+k', 'windows')).toBe(false)
    expect(matchChord({ ...e, keyCode: 229 }, 'mod+k', 'windows')).toBe(false)
  })

  test('an alt chord matches although Option changes the character on mac', () => {
    expect(matchChord(keydown({ key: '˚', code: 'KeyK', altKey: true }), 'alt+k', 'mac')).toBe(true)
  })
})

describe('chordHint', () => {
  test('renders mac glyphs with no separator, in Apple’s ⌃⌥⇧⌘ order', () => {
    expect(chordHint('mod+shift+n', 'mac')).toBe('⇧⌘N')
  })

  test('renders windows words joined with +', () => {
    expect(chordHint('mod+shift+n', 'windows')).toBe('Ctrl+Shift+N')
  })

  test('renders a single-modifier chord on both platforms', () => {
    expect(chordHint('mod+k', 'mac')).toBe('⌘K')
    expect(chordHint('mod+k', 'windows')).toBe('Ctrl+K')
  })

  test('mac Enter is the text-presentation return glyph, never the emoji', () => {
    expect(chordHint('mod+enter', 'mac')).toBe('⌘\u21A9\uFE0E')
    expect(parseChord('mod+enter').key).toBe('enter')
  })

  // The uppercase path would render `⇧⌘ARROWLEFT`, which is not a chord anyone
  // recognises — and this is what a context menu actually shows the user.
  test('renders a named key as a glyph on mac and a word on windows', () => {
    expect(chordHint('mod+shift+left', 'mac')).toBe('⇧⌘←')
    expect(chordHint('mod+shift+left', 'windows')).toBe('Ctrl+Shift+Left')
    expect(chordHint('mod+enter', 'windows')).toBe('Ctrl+Enter')
    expect(chordHint('ctrl+alt+shift+space', 'mac')).toBe('⌃⌥⇧␣')
    expect(chordHint('esc', 'mac')).toBe('⎋')
    expect(chordHint('esc', 'windows')).toBe('Esc')
    const keys = ['delete', 'home', 'end', 'pageup', 'pagedown']
    expect(keys.map((key) => chordHint(key, 'mac'))).toEqual([
      '⌦',
      '\u2196\uFE0E',
      '\u2198\uFE0E',
      '⇞',
      '⇟',
    ])
    expect(keys.map((key) => chordHint(key, 'windows'))).toEqual([
      'Delete',
      'Home',
      'End',
      'PageUp',
      'PageDown',
    ])
  })
})

describe('a literal ctrl token', () => {
  test('parses ctrl apart from mod, and only when named', () => {
    expect(parseChord('ctrl+`')).toEqual({
      mod: false,
      ctrl: true,
      shift: false,
      alt: false,
      key: '`',
    })
    expect('ctrl' in parseChord('mod+k')).toBe(false)
  })

  test('ctrl+` is the Control key on mac, where mod is Command', () => {
    expect(matchChord(keydown({ key: '`', ctrlKey: true }), 'ctrl+`', 'mac')).toBe(true)
    expect(matchChord(keydown({ key: '`', metaKey: true }), 'ctrl+`', 'mac')).toBe(false)
    expect(matchChord(keydown({ key: '`', ctrlKey: true, metaKey: true }), 'ctrl+`', 'mac')).toBe(
      false,
    )
  })

  test('ctrl+` is the Control key on windows too', () => {
    expect(matchChord(keydown({ key: '`', ctrlKey: true }), 'ctrl+`', 'windows')).toBe(true)
    expect(matchChord(keydown({ key: '`', metaKey: true }), 'ctrl+`', 'windows')).toBe(false)
  })

  test('isAppChord: ctrl counts on a non-letter key, not on a letter or an editing key', () => {
    expect(isAppChord('ctrl+`')).toBe(true)
    expect(isAppChord('ctrl+1')).toBe(true)
    expect(isAppChord('ctrl+e')).toBe(false)
    expect(isAppChord('ctrl+left')).toBe(false)
    expect(isAppChord('mod+k')).toBe(true)
    expect(isAppChord('`')).toBe(false)
  })

  test('hints', () => {
    expect(chordHint('ctrl+`', 'mac')).toBe('⌃`')
    expect(chordHint('ctrl+`', 'windows')).toBe('Ctrl+`')
  })
})

describe('isValidChord', () => {
  test.each([
    'mod+k',
    'k',
    '/',
    'mod++',
    '+',
    'mod+shift+left',
    'f2',
    'f24',
    'ctrl+`',
    'mod+space',
  ])('%s names a key', (chord) => expect(isValidChord(chord)).toBe(true))
  test.each(['', 'mod', 'mod+', 'mod+shift', 'mod+k+j', 'mod+banana', 'f25', 'mod+k++'])(
    '%j does not',
    (chord) => expect(isValidChord(chord)).toBe(false),
  )
})

describe('chordFromEvent', () => {
  test.each([
    ['mac', { key: 'k', code: 'KeyK', metaKey: true }, 'mod+k'],
    ['mac', { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true }, 'mod+shift+k'],
    ['mac', { key: '`', code: 'Backquote', ctrlKey: true }, 'ctrl+`'],
    ['linux', { key: 'k', code: 'KeyK', ctrlKey: true }, 'mod+k'],
    ['linux', { key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true }, 'mod+shift+%'],
    ['linux', { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }, 'alt+arrowleft'],
    ['linux', { key: ' ', code: 'Space', ctrlKey: true }, 'mod+space'],
    ['linux', { key: 'F2', code: 'F2' }, 'f2'],
    ['linux', { key: '+', code: 'NumpadAdd', ctrlKey: true }, 'mod++'],
    // Option types another character, so the letter on the key is what counts.
    ['mac', { key: 'ß', code: 'KeyS', altKey: true }, 'alt+s'],
    ['mac', { key: '\u00a0', code: 'Space', altKey: true }, 'alt+space'],
    ['mac', { key: 'Dead', code: 'KeyE', altKey: true }, 'alt+e'],
    // A layout of another script, and one that is only another Latin arrangement.
    ['linux', { key: 'ы', code: 'KeyS', ctrlKey: true }, 'mod+s'],
    ['linux', { key: 'a', code: 'KeyQ', ctrlKey: true }, 'mod+a'],
    ['linux', { key: 'ю', code: 'Period', ctrlKey: true }, 'mod+.'],
    ['mac', { key: 'ת', code: 'Comma', metaKey: true }, 'mod+,'],
    ['linux', { key: 'ü', code: 'BracketLeft', ctrlKey: true }, 'mod+ü'],
    ['linux', { key: 'Unidentified', code: 'Backquote', ctrlKey: true }, 'mod+`'],
    ['windows', { key: 'ContextMenu', code: 'ContextMenu' }, 'contextmenu'],
  ] as const)('%s: %j spells %s, and the chord matches the press again', (os, init, chord) => {
    const event = keydown(init)
    expect(chordFromEvent(event, os)).toBe(chord)
    expect(matchChord(event, chord, os)).toBe(true)
  })

  test('a modifier alone, a dead key and the Windows key spell nothing', () => {
    expect(
      chordFromEvent(keydown({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), 'mac'),
    ).toBeUndefined()
    expect(chordFromEvent(keydown({ key: 'Dead', code: 'BracketLeft' }), 'mac')).toBeUndefined()
    expect(
      chordFromEvent(keydown({ key: 'k', code: 'KeyK', metaKey: true }), 'windows'),
    ).toBeUndefined()
  })
})

test('a key named like an Object.prototype member is a plain, invalid key', () => {
  expect(parseChord('mod+constructor').key).toBe('constructor')
  expect(isValidChord('mod+constructor')).toBe(false)
  expect(isValidChord('mod+__proto__')).toBe(false)
})
