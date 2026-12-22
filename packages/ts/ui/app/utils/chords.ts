/**
 * Portable keyboard-chord parsing, matching and display. This lives in
 * `@determined/ui` because ui is the lowest layer: `markdown-ui` and
 * `@sdlc/app-frame` both consume it, so the palette and the markdown
 * surface bind chords without a dependency on the frame. Layer utils are
 * auto-imported, so consumers use these names unprefixed.
 *
 * A chord is a string like `'mod+shift+n'` — `mod` resolves to ⌘ on mac /
 * Ctrl on windows and linux, by the `os` the caller passes, matching the agentpants
 * `matchesKeybinding` idiom this file ports
 * (apps/agentpants/src-nuxt/app/config/keybindings.ts +
 * composables/useKeybinding.ts), simplified: a chord string can't express
 * "don't care about shift", so every unlisted modifier means "must be
 * absent" (unlike agentpants' tri-state modifiers).
 */

import type { DOs } from './os'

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
 * hyphenation, since `matchChord` compares against a lowercased `e.key`, and
 * minus its legacy `delete: 'backspace'`. `space` earns a slot because
 * `parseChord` trims each token, so the space key has no other spelling.
 */
const KEY_ALIASES: Record<string, string> = {
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  esc: 'escape',
  space: ' ',
}

/** Splits a chord string like `'mod+shift+n'` into its modifier flags + key. */
export function parseChord(chord: string): ParsedChord {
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
  return { mod, ...(ctrl ? { ctrl: true as const } : {}), shift, alt, key }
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
 * Exact-match a `KeyboardEvent` against a portable chord for the given OS.
 * `mod` resolves to `metaKey` on mac / `ctrlKey` elsewhere; the OTHER
 * cross-platform modifier key must also be false, so an accidental extra
 * modifier doesn't over-match a chord that didn't ask for it.
 *
 * By default (mirrors agentpants' `matchesKeybinding` skipInInput block) a
 * typing user, per `isEditableTarget`, never matches, regardless of whether the
 * modifiers/key otherwise match. The keybinding dispatcher passes
 * `allowEditable` and makes that call per command in `pickBinding`
 * (app-frame's `utils/keybindingPick.ts`).
 */
export function matchChord(
  e: KeyboardEvent,
  chord: string,
  os: DOs,
  options?: { allowEditable?: boolean },
): boolean {
  if (!options?.allowEditable && isEditableTarget(eventTarget(e))) return false

  const parsed = parseChord(chord)
  // `mod` is Command on mac and Control elsewhere; a literal `ctrl` is Control everywhere.
  const wantMeta = parsed.mod && os === 'mac'
  const wantCtrl = Boolean(parsed.ctrl) || (parsed.mod && os !== 'mac')

  if (e.metaKey !== wantMeta) return false
  if (e.ctrlKey !== wantCtrl) return false
  if (e.shiftKey !== parsed.shift) return false
  if (e.altKey !== parsed.alt) return false
  if (e.key.toLowerCase() === parsed.key) return true
  // Shift changes `e.key` for punctuation and digits (⇧[ reports `{`), so a
  // shifted chord naming one also matches the physical key. Unshifted chords
  // match `e.key` only: on other layouts the same physical key types another
  // character (German `Slash` types `-`).
  if (!parsed.shift) return false
  const code =
    KEY_CODES[parsed.key] ?? (/^[0-9]$/.test(parsed.key) ? `Digit${parsed.key}` : undefined)
  return code !== undefined && e.code === code
}

/** `KeyboardEvent.code` for the punctuation keys a chord may name. */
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
 * (`ctrl+\``) has no such meaning. How the dispatcher uses this is
 * `pickBinding` in app-frame's `utils/keybindingPick.ts`.
 */
export function isAppChord(chord: string): boolean {
  const parsed = parseChord(chord)
  const literalCtrl = parsed.ctrl === true && !/^[a-z]$/.test(parsed.key)
  if (!parsed.mod && !literalCtrl) return false
  if (TEXT_EDITING_KEYS.has(parsed.key)) return false
  return !(TEXT_EDITING_LETTERS.has(parsed.key) && !parsed.alt)
}

/**
 * Keys whose NAME would be shouted by the plain uppercase path — `⌘⇧ARROWLEFT`
 * is not a chord anyone recognises. Two tables because this file already
 * honours two platform conventions: mac concatenates glyphs (⌘⇧), so the key is
 * a glyph too; windows joins words with `+` (Ctrl+Shift), so the key is a word.
 * Display only: parsing and matching never read these. U+21A9 (↩) has emoji
 * presentation on macOS, so it carries the text variation selector U+FE0E; the
 * arrows and ⇥ ⎋ ⌫ ␣ are text by default.
 */
const KEY_GLYPHS_MAC: Record<string, string> = {
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  enter: '\u21A9\uFE0E',
  escape: '⎋',
  backspace: '⌫',
  tab: '⇥',
  ' ': '␣',
}

const KEY_WORDS_WINDOWS: Record<string, string> = {
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  enter: 'Enter',
  escape: 'Esc',
  backspace: 'Backspace',
  tab: 'Tab',
  ' ': 'Space',
}

/**
 * Display string for a chord, for `DMenuItem.trailingHint` /
 * `UKbd`: mac glyphs concatenated with no separator in ctrl→mod→shift→alt→key
 * order (`'mod+shift+n'` → `'⌘⇧N'`); windows and linux capitalized modifier words
 * joined with `'+'` (`'mod+shift+n'` → `'Ctrl+Shift+N'`).
 */
export function chordHint(chord: string, os: DOs): string {
  const parsed = parseChord(chord)

  if (os === 'mac') {
    let out = ''
    if (parsed.ctrl) out += '⌃'
    if (parsed.mod) out += '⌘'
    if (parsed.shift) out += '⇧'
    if (parsed.alt) out += '⌥'
    out += KEY_GLYPHS_MAC[parsed.key] ?? parsed.key.toUpperCase()
    return out
  }

  const parts: string[] = []
  if (parsed.mod || parsed.ctrl) parts.push('Ctrl')
  if (parsed.shift) parts.push('Shift')
  if (parsed.alt) parts.push('Alt')
  parts.push(KEY_WORDS_WINDOWS[parsed.key] ?? parsed.key.toUpperCase())
  return parts.join('+')
}
