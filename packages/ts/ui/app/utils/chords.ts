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
 * Splits a chord string like `'mod+shift+n'` into its modifier flags + key. A last `+` with
 * nothing or another `+` before it is the plus key: `'mod++'`.
 */
export function parseChord(chord: string): ParsedChord {
  const plus = /(?:^|\+)\s*\+\s*$/.test(chord)
  const tokens = chord.split('+').map((t) => t.trim().toLowerCase())
  let mod = false
  let ctrl = false
  let shift = false
  let alt = false
  let key = ''
  for (const token of tokens) {
    if (token === 'mod') mod = true
    else if (token === 'ctrl') ctrl = true
    else if (token === 'shift') shift = true
    else if (token === 'alt') alt = true
    else key = KEY_ALIASES[token] ?? token
  }
  if (plus) key = '+'
  return { mod, ...(ctrl ? { ctrl: true as const } : {}), shift, alt, key }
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
}

/**
 * A chord string as the object TanStack Hotkeys reads. `pressed` is the key of
 * the event to match: it gives the spelling of a named key the table does not
 * list, such as `ContextMenu`.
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

/** Names a chord can give a key longer than one character, past the function keys. */
const NAMED_KEYS = new Set([...Object.keys(HOTKEY_NAMES), 'contextmenu'])

/** Can {@link matchChord} match this chord: does it name exactly one key? */
export function isValidChord(chord: string): boolean {
  const plus = /(?:^|\+)\s*\+\s*$/.test(chord)
  const names = chord
    .split('+')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => !['mod', 'ctrl', 'shift', 'alt'].includes(token))
  if (plus ? names.some((name) => name !== '') : names.length !== 1) return false
  const { key } = parseChord(chord)
  return [...key].length === 1 || NAMED_KEYS.has(key) || /^f([1-9]|1\d|2[0-4])$/.test(key)
}

/**
 * The chord a key press spells, for recording a shortcut: `mod` for ⌘ on mac and
 * Ctrl elsewhere, and the character the press typed, else the letter or digit
 * printed on the key. Undefined when no chord would match the press again: a
 * modifier alone, a dead key, or the Windows key.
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
  const typed = e.key === ' ' ? 'space' : e.key.toLowerCase()
  const printed = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code)
  const position = (printed?.[1] ?? printed?.[2])?.toLowerCase()
  // Option types another character on mac (⌥S is `ß`), so the key's own letter reads better.
  const keys = mac && e.altKey ? [position, typed] : [typed, position]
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
