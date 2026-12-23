import type { ModifierState } from './keys.ts'

/** The operating systems whose shortcut conventions differ. */
export type ChordOs = 'mac' | 'windows' | 'linux'

/**
 * What `mod` means: ⌘ on `mac`, Ctrl on every other system, and either one on `any`. `other` is
 * for an application that only asks whether it runs on a Mac.
 */
export type ChordPlatform = ChordOs | 'other' | 'any'

/** A chord's modifiers and its one key. */
export interface ParsedChord {
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod: boolean
  /** The ⌘, Windows or Super key itself, on every system. */
  meta: boolean
  /** The Ctrl key itself, on every system. */
  ctrl: boolean
  shift: boolean
  alt: boolean
  /** The lowercased `KeyboardEvent.key`: `k`, `arrowleft`, `/`, or a space for the space bar. */
  key: string
}

/** Names a person types for a key, mapped to its lowercased `KeyboardEvent.key`. */
const KEY_ALIASES: Record<string, string> = {
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  esc: 'escape',
  space: ' ',
  plus: '+',
}

/** `KeyboardEvent.code` of the punctuation keys. */
const KEY_CODES: Record<string, string> = {
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '-': 'Minus',
  '=': 'Equal',
  '`': 'Backquote',
}

/**
 * Splits a chord such as `mod+shift+p` into its modifiers (`mod`, `meta`, `ctrl`, `shift`, `alt`)
 * and its key. Throws when the chord does not name exactly one key, so an unknown modifier
 * (`cmd+k`) is an error too.
 */
export function parseChord(chord: string): ParsedChord {
  const modifiers = { mod: false, meta: false, ctrl: false, shift: false, alt: false }
  const keys: string[] = []
  for (const token of chord.split('+').map((t) => t.trim().toLowerCase())) {
    if (Object.hasOwn(modifiers, token)) modifiers[token as keyof typeof modifiers] = true
    else keys.push(Object.hasOwn(KEY_ALIASES, token) ? KEY_ALIASES[token]! : token)
  }
  const [key] = keys
  if (!key || keys.length > 1) throw new Error(`A chord names exactly one key: "${chord}"`)
  return { ...modifiers, key }
}

/**
 * One spelling per chord, to compare two of them: `shift+mod+k` and `mod+shift+k` give the same
 * string. `mod` stays `mod`, so `mod+k` and `ctrl+k` differ although both are Ctrl+K on Windows.
 */
export function chordIdentity(chord: string): string {
  const { key, ...modifiers } = parseChord(chord)
  const held = Object.entries(modifiers).filter(([, isHeld]) => isHeld)
  return [...held.map(([name]) => name), key].join('+')
}

/** The parts of a keyboard event that {@link matchChord} reads. */
export interface ChordEvent extends ModifierState {
  key: string
  code?: string
  getModifierState?: (key: string) => boolean
}

function modifiersMatch(event: ChordEvent, chord: ParsedChord, platform: ChordPlatform): boolean {
  if (event.altKey !== chord.alt) return false
  if (chord.mod && platform === 'any') {
    // One key is enough for `mod`. The other may be held only when the chord names one of them.
    if (!chord.meta && !chord.ctrl) return event.metaKey !== event.ctrlKey
    return (event.metaKey || !chord.meta) && (event.ctrlKey || !chord.ctrl)
  }
  const modIsMeta = platform === 'mac'
  return (
    event.metaKey === (chord.meta || (chord.mod && modIsMeta)) &&
    event.ctrlKey === (chord.ctrl || (chord.mod && !modIsMeta))
  )
}

/** A printable character that has no upper and lower case, so Shift is part of how it is typed. */
const isSymbol = (key: string) => key.length === 1 && key !== ' ' && key === key.toUpperCase()

/** The physical key of a letter, digit or punctuation key. */
function codeOf(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`
  return /^\d$/.test(key) ? `Digit${key}` : KEY_CODES[key]
}

/**
 * A letter, mark or digit of a layout without Latin letters. The Arabic B key types two characters,
 * `لا`. Latin letters outside ASCII do not count: a layout with `ı` or `é` has its own `i` and `w`.
 * Nor does punctuation, such as the `'` on the Hebrew W key or the `.` on the Russian slash key. A
 * Latin layout can have it there too, so such a key matches only what it types.
 */
const NON_LATIN = /^(?!\p{Script=Latin})[\p{L}\p{M}\p{Nd}]+$/u

function keyMatches(event: ChordEvent, chord: ParsedChord, platform: ChordPlatform): boolean {
  // Windows reports AltGr as Ctrl+Alt, but it types a character, such as `€`, or a dead key, such as
  // the `~` on Spanish AltGr+4. On macOS there is no AltGr, and Firefox reports ⌥ as AltGraph.
  const types = event.key.length === 1 || event.key === 'Dead'
  if (platform !== 'mac' && event.ctrlKey && types && event.getModifierState?.('AltGraph'))
    return false
  const pressed = event.key.toLowerCase() === chord.key
  // Some layouts need Shift for a symbol: German types `/` with ⇧7.
  if (pressed) return event.shiftKey === chord.shift || (!chord.shift && isSymbol(chord.key))
  // Shift and ⌥ change the character a key reports: ⇧[ gives `{`, and ⌥K gives `˚` on macOS. A
  // layout without Latin letters has no other way to press one: Ctrl+K gives `л` on a Russian one,
  // and Ctrl+[ gives `х`.
  const remapped =
    chord.alt || NON_LATIN.test(event.key) || (chord.shift && !/^[a-z]$/.test(chord.key))
  if (!remapped || event.shiftKey !== chord.shift) return false
  // A plain letter or digit is the key the layout means: Alt+A on AZERTY sits where Q is on QWERTY.
  if (/^[a-z\d]$/i.test(event.key)) return false
  const code = codeOf(chord.key)
  return code !== undefined && event.code === code
}

/**
 * Does a key press match a chord such as `mod+k`, `mod+shift+p`, `ctrl+shift+l` or `/`? A
 * modifier the chord does not name must not be held, except the Shift a layout needs to type a
 * symbol. It does not look at where the press landed. Throws when the chord does not name exactly
 * one key.
 */
export function matchChord(
  event: ChordEvent,
  chord: string,
  platform: ChordPlatform = 'any',
): boolean {
  const parsed = parseChord(chord)
  // Browser autofill sends keydown events that have no `key`.
  if (typeof event.key !== 'string') return false
  return modifiersMatch(event, parsed, platform) && keyMatches(event, parsed, platform)
}

/** Select all, copy, paste, cut, undo and redo. */
const EDITING_LETTERS = new Set(['a', 'c', 'v', 'x', 'z', 'y'])
const EDITING_KEYS = new Set([
  'arrowleft',
  'arrowright',
  'arrowup',
  'arrowdown',
  'backspace',
  'delete',
  'home',
  'end',
])

/**
 * Is this chord a command even while a text field has focus? It must hold `mod`, `meta` or `ctrl`,
 * and must not be one that text fields use for editing: the clipboard, undo, and moving or deleting
 * by word or line. A literal `ctrl` on a letter does not count, since ⌃A, ⌃E and ⌃K edit the line
 * on macOS.
 */
export function isAppChord(chord: string): boolean {
  const { mod, meta, ctrl, alt, key } = parseChord(chord)
  if (!mod && !meta && !(ctrl && !/^[a-z]$/.test(key))) return false
  return !EDITING_KEYS.has(key) && (alt || !EDITING_LETTERS.has(key))
}
