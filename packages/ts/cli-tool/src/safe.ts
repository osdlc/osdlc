/**
 * Text from outside the tool (a file's keys, a path, a message) made safe to
 * print on a terminal, or shown with its hidden characters made visible.
 */

import { stripControls } from '@osdlc/ux'

/**
 * `text` with every terminal control removed except line feeds and tabs, so
 * printing it cannot move the cursor, recolor the terminal or set its title.
 */
export function safe(text: string): string {
  return stripControls(text, { newline: true, tab: true })
}

/**
 * {@link safe} for text that must stay on one line (a list entry, a value in
 * brackets): line feeds and tabs show as `\n` and `\t` instead of breaking
 * the line, and every other terminal control is removed.
 */
export function safeLine(text: string): string {
  // Cleaned first: once line feeds and tabs are escaped, an unfinished CSI
  // would end on the `\` and take the line break with it.
  return safe(text).replaceAll('\n', '\\n').replaceAll('\t', '\\t')
}

/**
 * The characters {@link reveal} and {@link revealLine} show as an escape: C0,
 * DEL and C1 controls, the bidirectional controls, the zero-width characters
 * (U+200B to U+200D, U+2060, U+FEFF), the line and paragraph separators and
 * the tag characters.
 */
const REVEALED =
  // Matching controls is the point.
  // oxlint-disable-next-line no-control-regex
  /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{61C}\u{200B}-\u{200F}\u{2028}-\u{202E}\u{2060}\u{2066}-\u{2069}\u{FEFF}\u{E0000}-\u{E007F}]/gu

/** `\u{XXXX}`: the code point in uppercase hex, at least four digits. */
const escaped = (ch: string): string =>
  `\\u{${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`

/**
 * `text` with every hidden character shown as a visible escape, so a person
 * sees what the text holds. Unlike {@link safe}, nothing is removed.
 *
 * Each C0 control, DEL, C1 control, bidirectional control (U+061C, U+200E,
 * U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width character (U+200B,
 * U+200C, U+200D, U+2060, U+FEFF), line or paragraph separator (U+2028,
 * U+2029) and tag character (U+E0000 to U+E007F) becomes `\u{XXXX}`: its code
 * point in uppercase hex, at least four digits. An escape sequence shows as
 * `\u{001B}[31m`. Line feeds and tabs stay as they are, so the text keeps its
 * lines. An emoji joined by U+200D or tag characters shows its parts.
 *
 * The output is for people to read, not to parse back: a backslash in `text`
 * is left as it is, so `\u{001B}` in the output may have been in the input.
 * @experimental
 */
export function reveal(text: string): string {
  return text.replace(REVEALED, (ch) => (ch === '\n' || ch === '\t' ? ch : escaped(ch)))
}

/**
 * {@link reveal} for text that must stay on one line: a line feed, tab or
 * carriage return shows as `\n`, `\t` or `\r`, and every other character
 * {@link reveal} escapes shows as `\u{XXXX}`.
 *
 * The output is for people to read, not to parse back: a backslash in `text`
 * is left as it is.
 * @experimental
 */
export function revealLine(text: string): string {
  return text.replace(REVEALED, (ch) =>
    ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : escaped(ch),
  )
}
