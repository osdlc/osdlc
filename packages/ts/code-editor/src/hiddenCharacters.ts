/**
 * Markers for the characters a file can use to hide or reorder its text.
 *
 * This surface shows files that other people wrote, sometimes just before
 * their commands are run. A bidirectional control draws a line in another
 * order than a program reads it ("Trojan Source"), and a zero-width or tag
 * character draws nothing at all. Each is replaced by a marker that names it
 * on hover and to a screen reader. Only the drawing changes: the document, and
 * so what is saved or copied, keeps every character.
 */
import type { Extension } from '@codemirror/state'
import { highlightSpecialChars } from '@codemirror/view'

/**
 * What CodeMirror's own list (`Specials` in `@codemirror/view`) lacks.
 *
 * Left out on purpose, because ordinary text needs them and they reorder
 * nothing: U+200C and U+200D (Persian, Indic scripts, joined emoji), U+FE0E and
 * U+FE0F (text or emoji form), and the Mongolian variation selectors. So one of
 * them hidden between Latin letters is not marked either.
 */
const MORE_HIDDEN = new RegExp(
  '[' +
    '\\u034f\\u180e' + // combining grapheme joiner, Mongolian vowel separator
    '\\u115f\\u1160\\u3164\\uffa0' + // Hangul fillers
    '\\u17b4\\u17b5' + // Khmer inherent vowels
    '\\u202a-\\u202c\\u2068' + // embeddings, their pop, first strong isolate
    '\\u2060-\\u2065\\u206a-\\u206f' + // word joiner, invisible operators, deprecated controls
    '\\ufe00-\\ufe0d\\ufff0-\\ufff8' + // variation selectors 1 to 14, unassigned
    '\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}' + // shorthand and musical format controls
    '\\u{e0000}-\\u{e0fff}' + // tags, variation selectors 17 to 256, unassigned
    ']',
  'u',
)

/** Names that CodeMirror's own list lacks, for the controls that reorder text. */
const NAMES: ReadonlyMap<number, string> = new Map([
  [0x061c, 'arabic letter mark'],
  [0x202a, 'left-to-right embedding'],
  [0x202b, 'right-to-left embedding'],
  [0x202c, 'pop directional formatting'],
  [0x2068, 'first strong isolate'],
])

/** The marker's name: the code point, and what a tag character spells. */
function nameOf(code: number, description: string | null): string {
  const point = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`
  if (code >= 0xe0020 && code <= 0xe007e)
    return `Hidden character ${point}: tag "${String.fromCharCode(code - 0xe0000)}"`
  // CodeMirror names the well-known ones, and gives the others as `0x…`.
  const known = NAMES.get(code) ?? /^Control character (?!0x)(.+)$/.exec(description ?? '')?.[1]
  return `Hidden character ${point}${known ? `: ${known}` : ''}`
}

function marker(code: number, description: string | null, placeholder: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'cm-specialChar'
  el.textContent = placeholder
  el.title = nameOf(code, description)
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', el.title)
  return el
}

/**
 * Marks each character that hides or reorders text, such as a bidirectional control or a zero-width
 * space, with a marker that names it on hover and to a screen reader. The document keeps the
 * character. `CodeSurface` mounts it already. Do not mount `highlightSpecialChars` with options of
 * your own beside it: CodeMirror has one such config for an editor, and throws when two differ.
 *
 * @experimental
 */
export function codeHiddenCharacters(): Extension {
  // One `render` and one pattern for every call: CodeMirror refuses two configs that differ, and a
  // host may mount this beside `CodeSurface`, which has it.
  return highlightSpecialChars({ addSpecialChars: MORE_HIDDEN, render: marker })
}
