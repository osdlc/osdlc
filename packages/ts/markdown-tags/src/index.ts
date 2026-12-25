/**
 * Inline `#tag` lexing for Markdown note bodies, in three dialects: the
 * TypeScript twin of the `markdown-tags` crate. Each function gives the same
 * answer as its Rust namesake, and both run the shared `markdown-tags`
 * conformance suite.
 */

import { stripCode } from '@osdlc/markdown-link'

/** Every dialect name, default first. */
export const TAG_DIALECTS = ['obsidian', 'unicode', 'ascii'] as const

/**
 * Which inline-tag dialect to scan with: `obsidian` (the renderer's rule),
 * `unicode` or `ascii`. The README states each rule.
 */
export type TagDialect = (typeof TAG_DIALECTS)[number]

/**
 * The dialect used when a function is given none: `'obsidian'`, which reads
 * code, link destinations and reference definitions as not text and follows
 * Obsidian's rule for what a tag may hold.
 */
export const DEFAULT_TAG_DIALECT: TagDialect = 'obsidian'

/** Whether `value` names a dialect, for checking a setting value. */
export function isTagDialect(value: unknown): value is TagDialect {
  return (TAG_DIALECTS as readonly unknown[]).includes(value)
}

/**
 * Inline `#tag`s in a body, in encounter order.
 *
 * Not deduplicated: callers dedupe at different points, and deduping here
 * would decide which duplicate wins for them.
 *
 * @throws {RangeError} when `dialect` is not one of {@link TAG_DIALECTS}, as
 * a caller that skips the type checker can pass any value.
 */
export function inlineTags(body: string, dialect: TagDialect = DEFAULT_TAG_DIALECT): string[] {
  checkDialect(dialect)
  switch (dialect) {
    case 'obsidian':
      return scan(blankLinkSyntax(stripCode(body), body), OBSIDIAN)
    case 'unicode':
      return scan(body, UNICODE)
    case 'ascii':
      return scan(stripCode(body), ASCII)
  }
}

/**
 * The tag whose `#` sits at UTF-16 offset `index` in `text`, or `null`. It
 * applies the dialect's character rule only, with no code or link blanking,
 * for a caller that already holds plain text: the renderer's text node, or
 * the editor's inline parser, which reads code and links itself.
 *
 * @throws {RangeError} when `dialect` is not one of {@link TAG_DIALECTS}.
 */
export function tagAt(
  text: string,
  index: number,
  dialect: TagDialect = DEFAULT_TAG_DIALECT,
): string | null {
  checkDialect(dialect)
  return tagWith(text, index, RULES[dialect])
}

function checkDialect(dialect: unknown): asserts dialect is TagDialect {
  if (!isTagDialect(dialect)) {
    throw new RangeError(
      `unknown tag dialect ${shown(dialect)}: expected ${TAG_DIALECTS.join(', ')}`,
    )
  }
}

/**
 * `value` for an error message: a number, bigint or symbol by `String`, any
 * other value as JSON, and by its type alone where that gives nothing or
 * throws, as for a function or a circular object.
 */
function shown(value: unknown): string {
  // JSON turns NaN into null, throws on a bigint and drops a symbol.
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'symbol') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? `of type ${typeof value}`
  } catch {
    return `of type ${typeof value}`
  }
}

/** The `unicode` and `ascii` dialects from one body: `[unicode, ascii]`. */
export function extractBoth(body: string): [string[], string[]] {
  return [inlineTags(body, 'unicode'), inlineTags(body, 'ascii')]
}

/** One dialect's character tests. Each takes one code point. */
interface Rule {
  /** A `#` after this character may open a tag. */
  opensAfter: (c: string) => boolean
  /** The first character of a tag. */
  starts: (c: string) => boolean
  /** Every later character of a tag. */
  continues: (c: string) => boolean
  /** At least one character of the tag must pass this. */
  needsOne: (c: string) => boolean
}

const TAG_CHAR = /^[\p{Alphabetic}\p{N}_/-]$/u
const NOT_A_NUMBER = /^[\p{Alphabetic}_/-]$/u
// Rust's `char::is_whitespace` is the White_Space property. JavaScript's
// `\s` differs from it on U+0085 and U+FEFF, and `obsidian` follows `\s`
// because its rule is written as a JavaScript regex, in the crate's docs.
const WHITE_SPACE = /^\p{White_Space}$/u
const JS_SPACE = /^\s$/u
const ASCII_START = /^[A-Za-z_]$/
const ASCII_CHAR = /^[A-Za-z0-9_/-]$/

const isTagChar = (c: string) => TAG_CHAR.test(c)

const OBSIDIAN: Rule = {
  opensAfter: (c) => c === '(' || JS_SPACE.test(c),
  starts: isTagChar,
  continues: isTagChar,
  needsOne: (c) => NOT_A_NUMBER.test(c),
}

const UNICODE: Rule = {
  opensAfter: (c) => WHITE_SPACE.test(c),
  starts: isTagChar,
  continues: isTagChar,
  needsOne: () => true,
}

const ASCII: Rule = {
  opensAfter: (c) => c === '(' || WHITE_SPACE.test(c),
  starts: (c) => ASCII_START.test(c),
  continues: (c) => ASCII_CHAR.test(c),
  needsOne: () => true,
}

const RULES: Record<TagDialect, Rule> = { obsidian: OBSIDIAN, unicode: UNICODE, ascii: ASCII }

/**
 * Every tag in `text`. A port of the crate's `scan`. The crate skips past a
 * run that fails `needsOne`; this moves to the next `#`, which is the same
 * place, because a run holds no `#`.
 */
function scan(text: string, rule: Rule): string[] {
  const out: string[] = []
  let i = text.indexOf('#')
  while (i !== -1) {
    const tag = tagWith(text, i, rule)
    if (tag !== null) out.push(tag)
    i = text.indexOf('#', i + 1 + (tag?.length ?? 0))
  }
  return out
}

/**
 * The tag at `index` under `rule`: the longest run of tag characters after
 * the `#`, if the `#` may open a tag and the run passes `needsOne`. Reads
 * whole code points, as the crate reads chars.
 */
function tagWith(text: string, index: number, rule: Rule): string | null {
  if (text[index] !== '#') return null
  if (index > 0 && !rule.opensAfter(codePointBefore(text, index))) return null
  let end = index + 1
  let passes = false
  while (end < text.length) {
    const c = String.fromCodePoint(text.codePointAt(end)!)
    if (!(end === index + 1 ? rule.starts(c) : rule.continues(c))) break
    if (rule.needsOne(c)) passes = true
    end += c.length
  }
  return passes ? text.slice(index + 1, end) : null
}

function codePointBefore(text: string, index: number): string {
  const low = text.charCodeAt(index - 1)
  const high = text.charCodeAt(index - 2)
  const pair = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
  return text.slice(pair ? index - 2 : index - 1, index)
}

/**
 * Blank, to spaces, what the renderer never reads as text: the inside of an
 * inline link's or image's `(destination "title")`, and the rest of a link
 * reference definition's line after its `]:`. Newlines and the code point
 * count are kept. `text` is `source` with its code blanked, code point for
 * code point. The crate's `blank_link_syntax` documents the rules; this
 * follows the same steps.
 */
function blankLinkSyntax(text: string, source: string): string {
  if (!text.includes(']')) return text
  const chars = Array.from(text)
  const sourceLines = source.split('\n')
  if (text !== source) markCodeSpanLines(chars, sourceLines)
  blankDestinations(chars)
  // Most bodies define no reference; skip reading them line by line.
  if (text.includes(']:')) blankDefinitions(chars, sourceLines)
  return chars.join('')
}

/**
 * Put a backtick back on each line that holds only inline code, which
 * blanking made look like a blank line. The line is paragraph text, so it
 * ends no paragraph. The crate's `mark_code_span_lines` says how inline code
 * is told from block code.
 */
function markCodeSpanLines(chars: string[], sourceLines: string[]): void {
  const alone = sourceLines.map(isCodeAlone)
  if (!alone.includes(true)) return
  const probe = sourceLines.map((line, i) => (alone[i] ? line.replace(INDENT, '$&(') : line))
  let start = 0
  for (const [i, line] of stripCode(probe.join('\n')).split('\n').entries()) {
    const end = lineEnd(chars, start)
    if (alone[i] && LONE_PAREN.test(line) && isBlank(chars, start, end)) chars[start] = '`'
    start = end + 1
  }
}

/** Whether `line` would be only inline code in a paragraph. */
function isCodeAlone(line: string): boolean {
  return CODE_START.test(line) && LONE_PAREN.test(stripCode(line.replace(INDENT, '(')))
}

// CommonMark's blank characters are the space and the tab. The `\r` is a CRLF's.
const INDENT = /^[ \t\r]*/
/** A line whose text starts with a character that inline code can start with. */
const CODE_START = /^[ \t\r]*[`$<]/
const LONE_PAREN = /^[ \t\r]*\([ \t\r]*$/

const isBlankChar = (c: string | undefined) => c === ' ' || c === '\t' || c === '\r'

/** The index of the newline that ends the line at `start`, or the end. */
function lineEnd(chars: string[], start: number): number {
  const end = chars.indexOf('\n', start)
  return end === -1 ? chars.length : end
}

/**
 * Whether the `\` at `i` escapes a character. Before a newline it is a hard
 * line break or a plain `\`, and the newline may still end the paragraph.
 */
function escapes(chars: string[], i: number): boolean {
  return chars[i + 1] !== '\n'
}

function blankDestinations(chars: string[]): void {
  // Most bodies have no inline link; skip pairing parentheses for them.
  if (!chars.some((c, i) => c === ']' && chars[i + 1] === '(')) return
  const closes = parenCloses(chars)
  let open = 0
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    if (c === '\\' && escapes(chars, i)) i++
    else if (c === '\n' && endsParagraph(chars, i)) open = 0
    else if (c === '[') open++
    else if (c === ']' && open > 0) {
      open--
      const close = closes.get(i + 1)
      if (close !== undefined) {
        blank(chars, i + 2, close)
        i = close
      }
    }
  }
}

/**
 * For each `(`, the `)` that balances it within its paragraph. One stack
 * pass, so a paragraph of unclosed `(` costs linear time, not quadratic.
 */
function parenCloses(chars: string[]): Map<number, number> {
  const closes = new Map<number, number>()
  const stack: number[] = []
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    if (c === '\\' && escapes(chars, i)) i++
    else if (c === '\n' && endsParagraph(chars, i)) stack.length = 0
    else if (c === '(') stack.push(i)
    else if (c === ')') {
      const open = stack.pop()
      if (open !== undefined) closes.set(open, i)
    }
  }
  return closes
}

/** Whether the newline at `i` is followed by a blank line or the end. */
function endsParagraph(chars: string[], i: number): boolean {
  let j = i + 1
  while (chars[j] === ' ' || chars[j] === '\t') j++
  return j >= chars.length || chars[j] === '\n' || chars[j] === '\r'
}

/**
 * Reads block markers from the source: in `chars`, the spaces of a blanked code
 * span would pass for indentation or for the rest of a heading line.
 */
function blankDefinitions(chars: string[], sourceLines: string[]): void {
  // Whether a definition may start here, and whether the line before is text
  // of a paragraph that is in no list item, block quote or table.
  let mayStart = true
  let inParagraph = false
  let start = 0
  for (const line of sourceLines) {
    const end = lineEnd(chars, start)
    const colon = mayStart ? definitionColon(chars, start, line) : null
    if (colon !== null) blank(chars, colon + 1, end)
    else if (
      isBlank(chars, start, end) ||
      NOT_TEXT.test(line) ||
      (inParagraph && UNDERLINE.test(line))
    ) {
      mayStart = true
      inParagraph = false
    } else {
      inParagraph = (mayStart || inParagraph) && !IN_CONTAINER.test(line)
      mayStart = false
    }
    start = end + 1
  }
}

function isBlank(chars: string[], start: number, end: number): boolean {
  let i = start
  while (i < end && isBlankChar(chars[i])) i++
  return i === end
}

/**
 * An ATX heading (up to three spaces, one to six `#`, then a space, a tab or
 * the end of the line) or a thematic break. Neither is a paragraph, so a
 * definition may follow it directly.
 */
const NOT_TEXT = /^ {0,3}(?:#{1,6}(?![^ \t\r])|([-*_])(?:[ \t\r]*\1){2,}[ \t\r]*$)/
/** A setext heading's underline, when the line before it is paragraph text. */
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t\r]*$/
/**
 * A line that may be in a list item, a block quote, a table or an HTML block. An
 * indented line may go on with a list item. A `=` line or a short `-` line under
 * one is not an underline.
 */
const IN_CONTAINER = /^(?:[ \t\r]|[><]|(?:[-+*]|[0-9]+[.)])(?![^ \t\r]))|\|/
/**
 * A `[label]:` at the start of a line, where the label is not a footnote's and
 * holds something other than white space.
 */
const DEFINITION = /^( {0,3})\[(?!\^)(?=[ \t\r]*[^ \t\r\]])[^\\[\]]*(?:\\[^][^\\[\]]*)*\]:/u

/**
 * The index of the `:` when the line at `start` starts with `[label]:`, or
 * `null`. `source` is the line before its code was blanked. The label is read
 * from it, because CommonMark reads a definition before code. The brackets
 * around the label must not be code, which a span from the line before can be.
 */
function definitionColon(chars: string[], start: number, source: string): number | null {
  const found = DEFINITION.exec(source)
  if (!found || chars[start + found[1]!.length] !== '[') return null
  const colon = start + Array.from(found[0]).length - 1
  return chars[colon - 1] === ']' && chars[colon] === ':' ? colon : null
}

function blank(chars: string[], from: number, to: number): void {
  for (let k = from; k < to; k++) {
    if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' '
  }
}
