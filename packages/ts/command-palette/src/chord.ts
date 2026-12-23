import type { ModifierState } from './keys.ts'

/** What `mod` means: ⌘ on `mac`, Ctrl on `other`, and either one on `any`. */
export type ChordPlatform = 'mac' | 'other' | 'any'

interface ParsedChord {
  mod: boolean
  meta: boolean
  ctrl: boolean
  shift: boolean
  alt: boolean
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

function parseChord(chord: string): ParsedChord {
  const parsed = { mod: false, meta: false, ctrl: false, shift: false, alt: false }
  const keys: string[] = []
  for (const token of chord.split('+').map((t) => t.trim().toLowerCase())) {
    if (Object.hasOwn(parsed, token)) parsed[token as keyof typeof parsed] = true
    else keys.push(KEY_ALIASES[token] ?? token)
  }
  const [key] = keys
  if (!key || keys.length > 1) throw new Error(`A chord names exactly one key: "${chord}"`)
  return { ...parsed, key }
}

/** Does the chord hold a key that makes it a command, not text (`mod`, `ctrl` or `meta`)? */
export function isCommandChord(chord: string): boolean {
  const { mod, ctrl, meta } = parseChord(chord)
  return mod || ctrl || meta
}

/** The parts of a keyboard event that {@link matchChord} reads. */
export interface ChordEvent extends ModifierState {
  key: string
  code?: string
  getModifierState?: (key: string) => boolean
}

function modifiersMatch(event: ChordEvent, chord: ParsedChord, platform: ChordPlatform): boolean {
  if (event.altKey !== chord.alt) return false
  if (chord.mod && platform === 'any')
    return (
      (event.metaKey || event.ctrlKey) &&
      (event.metaKey || !chord.meta) &&
      (event.ctrlKey || !chord.ctrl)
    )
  return (
    event.metaKey === (chord.meta || (chord.mod && platform === 'mac')) &&
    event.ctrlKey === (chord.ctrl || (chord.mod && platform === 'other'))
  )
}

/** A printable character that has no upper and lower case, so Shift is part of how it is typed. */
const isSymbol = (key: string) => key.length === 1 && key !== ' ' && key === key.toUpperCase()

/** The physical key of a letter, digit or punctuation key. */
function codeOf(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`
  return /^\d$/.test(key) ? `Digit${key}` : KEY_CODES[key]
}

function keyMatches(event: ChordEvent, chord: ParsedChord): boolean {
  const pressed = event.key.toLowerCase() === chord.key
  // Some layouts need Shift for a symbol: German types `/` with ⇧7.
  if (pressed) return event.shiftKey === chord.shift || (!chord.shift && isSymbol(chord.key))
  // Shift and ⌥ change the character a key reports: ⇧[ gives `{`, and ⌥K gives `˚` on macOS. A
  // layout without Latin letters has no other way to press one: Ctrl+K gives `л` on a Russian one.
  const remapped =
    chord.alt || (/^[a-z]$/.test(chord.key) ? /^[^\0-\x7f]$/u.test(event.key) : chord.shift)
  if (!remapped || event.shiftKey !== chord.shift) return false
  // A plain letter or digit is the key the layout means: Alt+A on AZERTY sits where Q is on QWERTY.
  if (/^[a-z\d]$/i.test(event.key)) return false
  // Windows reports AltGr as Ctrl+Alt, but it types a character, such as `€`. Without Ctrl it is
  // ⌥ in Firefox on macOS, which reports that as AltGraph too.
  if (event.ctrlKey && event.getModifierState?.('AltGraph')) return false
  const code = codeOf(chord.key)
  return code !== undefined && event.code === code
}

/**
 * Does a key press match a chord such as `mod+k`, `mod+shift+p`, `ctrl+shift+l` or `/`? A
 * modifier the chord does not name must not be held, except the Shift a layout needs to type a
 * symbol. Throws when the chord does not name exactly one key.
 */
export function matchChord(
  event: ChordEvent,
  chord: string,
  platform: ChordPlatform = 'any',
): boolean {
  const parsed = parseChord(chord)
  // Browser autofill sends keydown events that have no `key`.
  if (typeof event.key !== 'string') return false
  return modifiersMatch(event, parsed, platform) && keyMatches(event, parsed)
}
