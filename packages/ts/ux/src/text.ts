/** Helpers for printing untrusted text to a terminal. */

import { eastAsianWidth } from 'get-east-asian-width'

/** Options for {@link stripControls}. */
export interface StripControlsOptions {
  /** Keep line feeds (`\n`). A carriage return is always removed. Default `false`. */
  readonly newline?: boolean
  /** Keep tabs (`\t`). Default `false`. */
  readonly tab?: boolean
}

const ESC = 0x1b
const BEL = 0x07
/** 8-bit C1 introducers and the string terminator. */
const C1_CSI = 0x9b
const C1_ST = 0x9c
/** The C1 controls, 7-bit (after ESC) and 8-bit, that open a string ended by ST. */
const STRING_7BIT = new Set([0x5d, 0x50, 0x58, 0x5e, 0x5f]) // ] P X ^ _
const STRING_8BIT = new Set([0x9d, 0x90, 0x98, 0x9e, 0x9f]) // OSC DCS SOS PM APC
/**
 * Bidirectional controls, which reorder the text around them: the marks ALM,
 * LRM and RLM, and the embeddings, overrides and isolates. A character-class
 * body.
 */
const BIDI = '\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069'

/** The C0 class body for each choice of kept tab and line feed. */
function c0Class(options: StripControlsOptions): string {
  const tab = options.tab === true
  const newline = options.newline === true
  if (tab && newline) return '\\u0000-\\u0008\\u000b-\\u001f'
  if (tab) return '\\u0000-\\u0008\\u000a-\\u001f'
  if (newline) return '\\u0000-\\u0009\\u000b-\\u001f'
  return '\\u0000-\\u001f'
}

/** The class body of the single characters {@link stripControls} removes with `options`. */
const controlClass = (options: StripControlsOptions): string =>
  `${c0Class(options)}\\u007f-\\u009f${BIDI}`

/** C0, DEL, C1 and the bidi controls: every single character {@link stripControls} removes. */
const CONTROL = new RegExp(`[${controlClass({})}]`)

/**
 * A global `RegExp` that matches, one character at a time, every control
 * character {@link stripControls} removes with the same `options`: C0 (a tab
 * or line feed kept by `options` excepted; a carriage return always
 * matches), DEL, C1 and the bidirectional controls.
 *
 * It does not know escape sequences, so it matches only the ESC or C1
 * introducer of one, not the rest. For a filter that must keep the text's
 * length, such as one that replaces each control with U+FFFD so offsets into
 * the text stay valid.
 */
export function controlPattern(options: StripControlsOptions = {}): RegExp {
  return new RegExp(`[${controlClass(options)}]`, 'g')
}

/**
 * `text` with every terminal control removed, so printing it cannot move the
 * cursor, change colors, set the window title, write the clipboard (OSC 52)
 * or send any other command to the terminal.
 *
 * Removed:
 *
 * - Escape sequences, whole: CSI (`ESC [` … final byte), the strings opened
 *   by OSC, DCS, SOS, PM and APC up to BEL or ST, or up to the next ESC,
 *   which ends the string and starts a new sequence, and two-character
 *   escapes such as `ESC c`. A sequence with no end stops before a line feed,
 *   or at the end of the text, so it cannot take the lines after it.
 * - The same sequences in their 8-bit C1 form (`U+009B` CSI, `U+009D` OSC
 *   and the rest), and every other C1 control, `U+0080`-`U+009F`.
 * - C0 controls, `U+0000`-`U+001F`, except a tab or line feed you keep with
 *   `options`. A carriage return is always removed.
 * - DEL, `U+007F`.
 * - The bidirectional controls: the marks `U+061C`, `U+200E` and `U+200F`,
 *   and `U+202A`-`U+202E` and `U+2066`-`U+2069`.
 *
 * Other text, including combining marks and emoji, is kept as is.
 */
export function stripControls(text: string, options: StripControlsOptions = {}): string {
  let out = ''
  let i = 0
  const n = text.length
  const code = (at: number) => (at < n ? text.charCodeAt(at) : -1)

  /**
   * The index after a string body that starts at `at`: past BEL or ST, or at
   * an ESC that is not ST, or at a line feed when there is no terminator
   * before it.
   */
  const skipString = (at: number): number => {
    while (at < n) {
      const c = code(at)
      if (c === 0x0a) return at
      if (c === BEL || c === C1_ST) return at + 1
      if (c === ESC) return code(at + 1) === 0x5c ? at + 2 : at
      at++
    }
    return n
  }

  /** The index after CSI parameters and intermediates that start at `at`, past the final byte. */
  const skipCsi = (at: number): number => {
    while (at < n) {
      const c = code(at)
      if (c >= 0x40 && c <= 0x7e) return at + 1
      // A byte that cannot be in a CSI ends it; the byte is handled on its own.
      if (c < 0x20 || c > 0x3f) return at
      at++
    }
    return n
  }

  while (i < n) {
    const c = code(i)
    if (c === ESC) {
      const next = code(i + 1)
      if (next === 0x5b) i = skipCsi(i + 2)
      else if (STRING_7BIT.has(next)) i = skipString(i + 2)
      else if (next >= 0x20 && next <= 0x7e) {
        // Intermediates 0x20-0x2F, then one final byte.
        let at = i + 1
        while (code(at) >= 0x20 && code(at) <= 0x2f) at++
        const final = code(at)
        i = final >= 0x30 && final <= 0x7e ? at + 1 : at
      } else i += 1
      continue
    }
    if (c === C1_CSI) {
      i = skipCsi(i + 1)
      continue
    }
    if (STRING_8BIT.has(c)) {
      i = skipString(i + 1)
      continue
    }
    const keep =
      (c === 0x0a && options.newline === true) ||
      (c === 0x09 && options.tab === true) ||
      !CONTROL.test(text[i]!)
    if (keep) out += text[i]
    i++
  }
  return out
}

/**
 * A template tag that cleans each value put into the template, as
 * {@link stripEach} returns for some options.
 * @experimental
 */
export type StripEachTag = (
  strings: TemplateStringsArray,
  ...values: readonly (string | number)[]
) => string

/**
 * A template tag that runs {@link stripControls} on each value on its own and
 * leaves the template's text as written: `` stripEach`${path}: ${error}` ``.
 *
 * Use it for a line made of untrusted values. To clean the line after it is
 * joined is not enough: a value that ends in an unfinished escape sequence,
 * such as `ESC ]`, takes the text after it as part of that sequence, and the
 * rest of the line is lost.
 *
 * Called with options, it returns a tag that uses them:
 * `` stripEach({ newline: true })`${path}: ${error}` ``.
 *
 * The template's own text is not cleaned, so it may hold color codes. A value
 * that holds them loses them.
 * @experimental
 */
export function stripEach(options: StripControlsOptions): StripEachTag
export function stripEach(
  strings: TemplateStringsArray,
  ...values: readonly (string | number)[]
): string
export function stripEach(
  first: StripControlsOptions | TemplateStringsArray,
  ...values: readonly (string | number)[]
): StripEachTag | string {
  if (isTemplate(first)) return joinStripped(first, values, {})
  return (strings, ...rest) => joinStripped(strings, rest, first)
}

const isTemplate = (
  value: StripControlsOptions | TemplateStringsArray,
): value is TemplateStringsArray => Array.isArray(value)

function joinStripped(
  strings: TemplateStringsArray,
  values: readonly (string | number)[],
  options: StripControlsOptions,
): string {
  // An invalid escape, such as the `\u` of `C:\users`, has only its raw text.
  const text = (i: number): string => strings[i] ?? strings.raw[i] ?? ''
  let out = text(0)
  values.forEach((value, i) => {
    out += stripControls(String(value), options) + text(i + 1)
  })
  return out
}

/**
 * The zero-width characters, the invisible format and filler characters, the
 * line and paragraph separators and the tag characters: what {@link reveal}
 * shows besides the controls. Variation selectors are not here, so an emoji
 * still renders. A class body for a `u` pattern.
 */
const HIDDEN =
  '\\u00ad\\u115f\\u1160\\u180e\\u200b-\\u200d\\u2028\\u2029\\u2060-\\u2064\\u3164' +
  '\\ufeff\\uffa0\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}'
/** The characters {@link reveal} shows as an escape. */
const REVEALED = new RegExp(`[${controlClass({ newline: true, tab: true })}${HIDDEN}]`, 'gu')
/** The characters {@link revealLine} shows as an escape. */
const REVEALED_LINE = new RegExp(`[${controlClass({})}${HIDDEN}]`, 'gu')

/** `\u{XXXX}`: the code point in uppercase hex, at least four digits. */
const escaped = (ch: string): string =>
  `\\u{${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`

/**
 * `text` with every hidden character shown as a visible escape, so a person
 * sees what the text holds. Unlike {@link stripControls}, nothing is removed.
 *
 * Each C0 control, DEL, C1 control, bidirectional control (U+061C, U+200E,
 * U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width character (U+200B,
 * U+200C, U+200D, U+2060, U+FEFF), invisible format or filler character (the
 * soft hyphen U+00AD, U+180E, the invisible operators U+2061 to U+2064, the
 * Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, and the interlinear
 * annotation characters U+FFF9 to U+FFFB), line or paragraph separator
 * (U+2028, U+2029) and tag character (U+E0000 to U+E007F) becomes
 * `\u{XXXX}`: its code point in uppercase hex, at least four digits. An
 * escape sequence shows as `\u{001B}[31m`. Line feeds and tabs stay as they
 * are, so the text keeps its lines. An emoji joined by U+200D or tag
 * characters shows its parts. Variation selectors (U+FE00 to U+FE0F, U+E0100
 * to U+E01EF) are left alone, so an emoji still renders.
 *
 * The output is for people to read, not to parse back: a backslash in `text`
 * is left as it is, so `\u{001B}` in the output may have been in the input.
 * @experimental
 */
export function reveal(text: string): string {
  return text.replace(REVEALED, escaped)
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
  return text.replace(REVEALED_LINE, (ch) =>
    ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : escaped(ch),
  )
}

let segmenter: Intl.Segmenter | undefined
const graphemes = (text: string): Iterable<Intl.SegmentData> =>
  (segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(text)

/**
 * Characters that take no column: nonspacing and enclosing marks, format
 * characters and controls. A spacing mark, such as a Devanagari vowel sign,
 * takes one, and so does a {@link DRAWN_FORMAT}.
 */
const INVISIBLE = /[\p{Mn}\p{Me}\p{Cf}\p{Cc}]/u
/**
 * Format characters that terminals draw in a column: the soft hyphen, and the
 * signs written before a number or word (`Prepended_Concatenation_Mark`,
 * which a `RegExp` cannot name).
 */
const DRAWN_FORMAT = /[\u00ad\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}]/u
/** Emoji shown in color by default, 2 columns wide. Flag letters and skin tones are among them. */
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u
/**
 * Symbols that can be part of an emoji. The ones that
 * {@link EMOJI_PRESENTATION} does not match are shown as text by default.
 */
const EMOJI_PART = /\p{Extended_Pictographic}/u
/** Asks for the emoji form of the character before it. */
const VS16 = '\ufe0f'
/** Hangul vowel and trailing-consonant jamo, which draw inside the syllable they join. */
const JOINING_JAMO = /[\u1160-\u11ff\ud7b0-\ud7ff]/

/**
 * The columns one grapheme cluster takes. The parts of an emoji sequence take
 * 2 together. Every other visible character adds its own, so a conjunct such
 * as Devanagari KSSA (KA, VIRAMA, SSA) takes 2, but a jamo that joins a
 * syllable adds none. {@link VS16} makes a character of 1 column take 2, as in
 * a keycap.
 */
function clusterWidth(cluster: string): number {
  let letters = 0
  let emoji = 0
  for (const char of cluster) {
    if (char === VS16) {
      if (emoji > 0) emoji = 2
      else if (letters === 1) letters = 2
      continue
    }
    if (INVISIBLE.test(char) && !DRAWN_FORMAT.test(char)) continue
    const width = eastAsianWidth(char.codePointAt(0)!)
    if (EMOJI_PRESENTATION.test(char)) emoji = 2
    else if (EMOJI_PART.test(char)) emoji = emoji > 0 ? 2 : width
    else if (letters === 0 || !JOINING_JAMO.test(char)) letters += width
  }
  return letters + emoji
}

/**
 * The number of terminal columns `text` takes, as a terminal that gives each
 * character its own columns draws it. East Asian wide and fullwidth
 * characters and emoji take 2 columns. An emoji sequence, such as a flag or
 * a family joined with zero-width joiners, takes 2 in all, and so does a
 * modern Hangul syllable written as separate jamo. Nonspacing and enclosing
 * marks take 0, and so do format characters such as a zero-width joiner,
 * except the soft hyphen and the Arabic, Syriac and Kaithi signs written
 * before a number or word. Every other character takes 1: spacing marks,
 * East Asian ambiguous characters and symbols shown as text, such as `❤`
 * without `U+FE0F`, are among them. Remove controls first with
 * {@link stripControls}; any left count 0. A tab counts 0 too, because its
 * width depends on the column it starts at, so replace tabs with spaces
 * before you measure.
 */
export function displayWidth(text: string): number {
  let width = 0
  for (const { segment } of graphemes(text)) width += clusterWidth(segment)
  return width
}

/** Options for {@link fitWidth}. */
export interface FitWidthOptions {
  /** What marks cut text. Default `…`. Use `''` for none. */
  readonly ellipsis?: string
  /** Pad with spaces to exactly `width` columns. Default `false`. */
  readonly pad?: boolean
}

/**
 * `text` cut to at most `width` columns, as {@link displayWidth} counts
 * them. Cut text ends in `options.ellipsis`, inside the width. The cut falls
 * between grapheme clusters, so a combining mark stays with its letter and a
 * wide character is never split; a column a wide character could not fill
 * is left empty. When the ellipsis is wider than `width`, the text is cut
 * with no ellipsis. With `pad`, the result is padded with spaces to exactly
 * `width` columns.
 *
 * `text` should be one line with no controls or tabs; run
 * {@link stripControls} first.
 *
 * @throws RangeError when `width` is not a non-negative integer.
 */
export function fitWidth(text: string, width: number, options: FitWidthOptions = {}): string {
  if (!Number.isInteger(width) || width < 0) {
    throw new RangeError(`ux: width ${width} is not a non-negative integer`)
  }
  const padTo = (s: string, used: number) =>
    options.pad === true ? s + ' '.repeat(width - used) : s
  const full = displayWidth(text)
  if (full <= width) return padTo(text, full)
  let ellipsis = options.ellipsis ?? '…'
  let ellipsisWidth = displayWidth(ellipsis)
  if (ellipsisWidth > width) {
    ellipsis = ''
    ellipsisWidth = 0
  }
  const budget = width - ellipsisWidth
  let kept = ''
  let used = 0
  for (const { segment } of graphemes(text)) {
    const w = clusterWidth(segment)
    if (used + w > budget) break
    kept += segment
    used += w
  }
  return padTo(kept + ellipsis, used + ellipsisWidth)
}
