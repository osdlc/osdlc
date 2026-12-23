import { parseChord, type ChordOs } from './chord.ts'

/**
 * macOS joins glyphs (⌘⇧P) and the others join words (Ctrl+Shift+P), so a named key is a glyph on
 * one and a word on the other. ↩ has an emoji form on macOS, so it carries the text variation
 * selector U+FE0E.
 */
const KEY_GLYPHS: Record<string, string> = {
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  enter: '\u21A9\uFE0E',
  escape: '⎋',
  backspace: '⌫',
  delete: '⌦',
  tab: '⇥',
  home: '↖',
  end: '↘',
  pageup: '⇞',
  pagedown: '⇟',
  ' ': '␣',
}

const KEY_WORDS: Record<string, string> = {
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  enter: 'Enter',
  escape: 'Esc',
  backspace: 'Backspace',
  delete: 'Del',
  tab: 'Tab',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  ' ': 'Space',
  '+': 'Plus',
}

/** How a menu or a button shows a chord: `mod+shift+p` is `⌘⇧P` on macOS and `Ctrl+Shift+P` elsewhere. */
export function chordHint(chord: string, os: ChordOs): string {
  const { mod, meta, ctrl, shift, alt, key } = parseChord(chord)
  if (os === 'mac') {
    const modifiers = [ctrl && '⌃', (mod || meta) && '⌘', shift && '⇧', alt && '⌥']
    return [...modifiers, KEY_GLYPHS[key] ?? key.toUpperCase()].filter(Boolean).join('')
  }
  const modifiers = [
    meta && (os === 'windows' ? 'Win' : 'Super'),
    (mod || ctrl) && 'Ctrl',
    shift && 'Shift',
    alt && 'Alt',
  ]
  return [...modifiers, KEY_WORDS[key] ?? key.toUpperCase()].filter(Boolean).join('+')
}
