/**
 * Portable keyboard-chord parsing, matching and display. Matching and display
 * are TanStack Hotkeys', behind this file's chord strings. This lives in
 * `@osdlc/ui` because ui is the lowest layer: an app frame and a
 * markdown surface can both consume it, so the palette and the markdown
 * surface bind chords without a dependency on the frame. Layer utils are
 * auto-imported, so consumers use these names unprefixed.
 *
 * A chord is a string like `'mod+shift+n'` — `mod` resolves to ⌘ on mac /
 * Ctrl on windows and linux, by the `os` the caller passes. A modifier the
 * chord does not name must be absent, except one the keyboard layout needs to
 * type the chord's symbol or digit: Shift, or AltGr, which Windows can report as
 * Ctrl and Alt.
 *
 * @experimental
 */

import {
  formatForDisplay,
  matchesKeyboardEvent,
  type LogicalKey,
  type RawHotkeyChord,
} from '@tanstack/hotkeys'

import type { DsOs } from './os'

export interface ParsedChord {
  mod: boolean
  /**
   * A literal Control key, distinct from `mod` on macOS (`ctrl+\`` is the terminal's
   * toggle there, where `mod` is Command). Present only when the chord names it.
   */
  ctrl?: true
  shift: boolean
  alt: boolean
  key: string
}

/**
 * Key-token aliases, so a registration can spell a key the way a person does.
 * The names on the right are what `KeyboardEvent.key` actually reports,
 * lowercased: the left-arrow event says `ArrowLeft`, so an unaliased `left`
 * would never match.
 *
 * The table is Vue's own `keyNames` (what backs `@keydown.left`) minus its
 * hyphenation, since a parsed key is a lowercased `e.key`, and minus its
 * legacy `delete: 'backspace'`. `space` earns a slot because `parseChord`
 * trims each token, so the space key has no other spelling.
 */
const KEY_ALIASES: Record<string, string> = {
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  esc: 'escape',
  space: ' ',
}

/**
 * The modifiers of a chord and the names of its keys, lowercased. A chord that is
 * one key press names one key; `''` stands for a missing name.
 */
function chordTokens(chord: string): Omit<ParsedChord, 'key'> & { keys: string[] } {
  const tokens: ReturnType<typeof chordTokens> = { mod: false, shift: false, alt: false, keys: [] }
  for (const part of chord.split('+')) {
    const token = part.trim().toLowerCase()
    if (token === 'mod') tokens.mod = true
    else if (token === 'ctrl') tokens.ctrl = true
    else if (token === 'shift') tokens.shift = true
    else if (token === 'alt') tokens.alt = true
    else tokens.keys.push(token)
  }
  if (/(?:^|\+)\s*\+\s*$/.test(chord)) {
    tokens.keys = [...tokens.keys.filter((name) => name !== ''), '+']
  }
  return tokens
}

/**
 * Splits a chord string like `'mod+shift+n'` into its modifier flags + key. A last `+` with
 * nothing or another `+` before it is the plus key: `'mod++'`.
 */
export function parseChord(chord: string): ParsedChord {
  const { keys, ...modifiers } = chordTokens(chord)
  const key = keys.at(-1) ?? ''
  return { ...modifiers, key: Object.hasOwn(KEY_ALIASES, key) ? KEY_ALIASES[key]! : key }
}

/** The named keys whose spelling is not their uppercase form: TanStack's key names are case-sensitive. */
const HOTKEY_NAMES: Record<string, LogicalKey> = {
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  backspace: 'Backspace',
  delete: 'Delete',
  end: 'End',
  enter: 'Enter',
  escape: 'Escape',
  home: 'Home',
  insert: 'Insert',
  pagedown: 'PageDown',
  pageup: 'PageUp',
  tab: 'Tab',
  ' ': 'Space',
  contextmenu: 'ContextMenu',
}

/**
 * A chord string as the object TanStack Hotkeys reads. `pressed` is the key of
 * the event to match: it gives the spelling of a named key the table does not
 * list, such as `PrintScreen`.
 */
function toHotkey(chord: string, pressed?: string): RawHotkeyChord {
  const { mod, ctrl = false, shift, alt, key } = parseChord(chord)
  // `ß` has no one-letter uppercase form.
  const upper = key.length === 1 && key.toUpperCase().length > 1 ? key : key.toUpperCase()
  const name = key.length > 1 && pressed?.toLowerCase() === key ? pressed : upper
  return { mod, ctrl, shift, alt, key: HOTKEY_NAMES[key] ?? (name as LogicalKey) }
}

/**
 * Is this event target a place where a keystroke is TEXT, not a command?
 *
 * `<select>` belongs here with the text controls because a native select
 * consumes bare letter keys to jump between options, so a bare chord over one
 * — `f2`, notes' rename — takes a keystroke the control was using.
 * `role="textbox"`/`"searchbox"` catch an ARIA text control that is none of the
 * four. `combobox` is deliberately absent: Nuxt UI puts it on a plain
 * BUTTON, which is not a text control and must keep receiving chords.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  // A structural assertion rather than `instanceof HTMLElement`, and
  // load-bearing: this module is unit-tested with plain-object targets
  // rather than real elements, and may run where `HTMLElement` is not a
  // global, so `instanceof` would reject them. Naming only the three
  // members actually read — rather than intersecting `HTMLElement` — also keeps
  // `getAttribute` genuinely optional, which is what lets the plain test
  // fixtures omit it.
  const el = target as {
    tagName?: string
    isContentEditable?: boolean
    getAttribute?: (name: string) => string | null
  } | null
  if (!el) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  const role = el.getAttribute?.('role')
  return role === 'textbox' || role === 'searchbox'
}

/**
 * The element the user is really in. `e.target` RETARGETS a node inside a
 * shadow root to its host, so an input in a web component would read as a plain
 * custom element and slip the guard. Absent on the plain objects the unit tests
 * build, hence the `typeof` check; identical to `e.target` whenever no shadow
 * root is involved.
 */
function eventTarget(e: KeyboardEvent): EventTarget | null {
  return typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target
}

/** Did this keystroke start in a text control? Reads the real target through shadow roots. */
export function isEditableEvent(e: KeyboardEvent): boolean {
  return isEditableTarget(eventTarget(e))
}

/**
 * Match a `KeyboardEvent` against a portable chord for the given OS. An extra
 * modifier does not match, except as the file header says. A key that does not
 * type a character a chord can name, such as a Russian letter, counts by its
 * position.
 *
 * By default a typing user, per `isEditableTarget`, never matches, regardless of whether the
 * modifiers/key otherwise match. The keybinding dispatcher passes
 * `allowEditable` and makes that call per command.
 */
export function matchChord(
  e: KeyboardEvent,
  chord: string,
  os: DsOs,
  options?: { allowEditable?: boolean },
): boolean {
  if (!options?.allowEditable && isEditableTarget(eventTarget(e))) return false

  return matchesKeyboardEvent(e, toHotkey(chord, e.key), os)
}

/**
 * Does this chord name exactly one key: one character, a function key, or a named
 * key this file knows? A few other named keys (`printscreen`) match too, but do
 * not count here.
 */
export function isValidChord(chord: string): boolean {
  if (chordTokens(chord).keys.length !== 1) return false
  const { key } = parseChord(chord)
  return (
    [...key].length === 1 || Object.hasOwn(HOTKEY_NAMES, key) || /^f([1-9]|1\d|2[0-4])$/.test(key)
  )
}

/** What the punctuation keys type on a US keyboard, by `KeyboardEvent.code`. */
const US_PUNCTUATION: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
}

/**
 * The chord a key press spells, for recording a shortcut: `mod` for ⌘ on mac and
 * Ctrl elsewhere, and the character the press typed. What the key types on a US
 * keyboard stands in where that character would not do: with Option on mac, and
 * for a character that is neither ASCII nor a Latin letter, whose chord would stop
 * working on another layout. Undefined when no chord would match the press again:
 * a modifier alone, most dead keys, or the Windows key.
 */
export function chordFromEvent(e: KeyboardEvent, os: DsOs): string | undefined {
  const mac = os === 'mac'
  if (!mac && e.metaKey) return undefined
  const modifiers = [
    ...((mac ? e.metaKey : e.ctrlKey) ? ['mod'] : []),
    ...(mac && e.ctrlKey ? ['ctrl'] : []),
    ...(e.shiftKey ? ['shift'] : []),
    ...(e.altKey ? ['alt'] : []),
  ]
  const typed = e.key === ' ' || e.code === 'Space' ? 'space' : e.key.toLowerCase()
  const printed = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code)
  const position = (printed?.[1] ?? printed?.[2])?.toLowerCase() ?? US_PUNCTUATION[e.code]
  // Option types another character on mac (⌥S is `ß`), so the key's own letter reads better.
  const otherScript =
    !/^[ -~]+$/.test(e.key) && (e.code.startsWith('Key') || !/\p{Script=Latin}/u.test(e.key))
  const keys = (mac && e.altKey) || otherScript ? [position, typed] : [typed, position]
  return keys
    .filter((key) => key !== undefined)
    .map((key) => [...modifiers, key].join('+'))
    .find((chord) => isValidChord(chord) && matchChord(e, chord, os, { allowEditable: true }))
}

const TEXT_EDITING_LETTERS = new Set(['a', 'c', 'v', 'x', 'z', 'y'])
const TEXT_EDITING_KEYS = new Set([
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
 * May this chord reach the app from inside a text control? Yes when it holds
 * `mod`, or a literal `ctrl` on a key that is not a letter, and is not one of
 * the chords text controls use for editing (select all, clipboard, undo/redo,
 * and caret/word moves). Ctrl on a letter does not count: on macOS ctrl+a/e/k
 * are the text fields' own line-editing keys. Ctrl on a symbol or digit
 * (`ctrl+\``) has no such meaning. A binding picker
 * uses this to choose between chords.
 */
export function isAppChord(chord: string): boolean {
  const parsed = parseChord(chord)
  const literalCtrl = parsed.ctrl === true && !/^[a-z]$/.test(parsed.key)
  if (!parsed.mod && !literalCtrl) return false
  if (TEXT_EDITING_KEYS.has(parsed.key)) return false
  return !(TEXT_EDITING_LETTERS.has(parsed.key) && !parsed.alt)
}

/**
 * The key labels that differ from TanStack's. On mac the modifiers are glyphs,
 * so the key is one too; ↩ ↖ ↘ have an emoji form that macOS can pick, so
 * they carry the text variation selector U+FE0E. On windows and linux the
 * modifiers are words, so the key is a word.
 */
const KEY_LABELS_MAC = {
  Enter: '\u21A9\uFE0E',
  Escape: '⎋',
  Home: '\u2196\uFE0E',
  End: '\u2198\uFE0E',
  PageUp: '⇞',
  PageDown: '⇟',
}
const KEY_LABELS_WORDS = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Enter: 'Enter',
  Space: 'Space',
  Tab: 'Tab',
}

/**
 * Display string for a chord, for `DsMenuItem.trailingHint` / `UKbd`: on mac,
 * glyphs with no separator in Apple's ⌃⌥⇧⌘ order (`'mod+shift+n'` → `'⇧⌘N'`);
 * on windows and linux, words joined with `'+'` (`'mod+shift+n'` →
 * `'Ctrl+Shift+N'`).
 */
export function chordHint(chord: string, os: DsOs): string {
  return formatForDisplay(toHotkey(chord), {
    platform: os,
    separatorToken: os === 'mac' ? '' : '+',
    keyLabels: os === 'mac' ? KEY_LABELS_MAC : KEY_LABELS_WORDS,
  })
}
