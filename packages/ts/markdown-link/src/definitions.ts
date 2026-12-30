/**
 * Link reference definitions: `[label]: path "Title"`. A port of the
 * `markdown-link` crate's `link_definitions`.
 *
 * A definition is not a link in the text, so the body scan does not report it,
 * but it holds a path as a link does.
 */

import type { ScanOptions } from './body-links.ts'
import { regions } from './code.ts'
import { type TextRange, isSpaceUnit, trim } from './parse.ts'

/** A link reference definition, `[label]: url "Title"`, as `linkDefinitions` finds it. */
export interface LinkDefinition {
  /** The label as written between the brackets. */
  label: string
  /**
   * The URL as written, without the `<` and `>` around it. To resolve a
   * relative one, pass it to `mdLinkTarget`.
   */
  raw: string
  /** The title as written between its quotes or parentheses, or `null`. */
  title: string | null
  /**
   * The UTF-16 offsets of `raw` within the body: what to replace to point the
   * definition elsewhere.
   */
  url: TextRange
  /** UTF-16 offset within the body of the `[`. The Rust crate reports byte offsets. */
  start: number
  /** UTF-16 offset within the body just past the URL and any title. */
  end: number
}

/**
 * Every link reference definition in a body, in order.
 *
 * A definition is `[label]:`, a URL, and nothing more or a title in `"…"`,
 * `'…'` or `(…)`, much as CommonMark reads it:
 *
 * - It starts its line, after any indentation, `>` and list markers. An
 *   indented one is code when `options` says so.
 * - The label holds a character other than whitespace, and no `[` or `]` but
 *   after a `\`. `[^1]: …` is a footnote, not a definition.
 * - The URL is `<…>`, which may hold spaces, or a run without whitespace whose
 *   parentheses balance. An empty one is not read.
 *
 * Every URL is reported, an external one too, where a body scan reports only
 * relative links.
 *
 * Unlike CommonMark, a definition stays on one line, so one whose URL is on
 * the next line is not found, nor a title there. And one right after a line of
 * a paragraph is read, where CommonMark goes on with the paragraph. Any Unicode
 * whitespace ends a URL without `<` and `>`, as in a body scan, where CommonMark
 * lets one hold a no-break space.
 *
 * `codeRules` says what is code, and `skipHtmlComments` whether a definition
 * in an HTML comment is left out. Only the `[` has to be outside them. The
 * other two options have no effect.
 */
export function linkDefinitions(body: string, options: ScanOptions = {}): LinkDefinition[] {
  const out: LinkDefinition[] = []
  if (!body.includes(']:')) return out
  const hidden = regions(body, options.codeRules ?? 'commonmark').filter(
    (region) => region.kind === 'code' || options.skipHtmlComments === true,
  )
  let next = 0
  let offset = 0
  for (const line of body.split('\n')) {
    const definition = readLine(line, offset)
    if (definition !== null) {
      while (next < hidden.length && hidden[next]!.end <= definition.start) next++
      if (next === hidden.length || definition.start < hidden[next]!.start) out.push(definition)
    }
    offset += line.length + 1
  }
  return out
}

/** The definition `line` holds, where `line` starts at `offset` of the body, or `null`. */
function readLine(line: string, offset: number): LinkDefinition | null {
  const open = textStart(line)
  if (line[open] !== '[') return null
  const labelEnd = delimited(line, open + 1, ']', '[')
  if (labelEnd === -1 || line[labelEnd + 1] !== ':') return null
  const label = line.slice(open + 1, labelEnd)
  if (trim(label) === '' || label.startsWith('^')) return null
  const at = skipGap(line, labelEnd + 2)
  let urlStart = at
  let urlEnd: number
  let end: number
  if (line[at] === '<') {
    urlStart = at + 1
    urlEnd = delimited(line, urlStart, '>', '<')
    end = urlEnd + 1
  } else {
    urlEnd = bareUrlEnd(line, at)
    end = urlEnd
  }
  if (urlEnd <= urlStart) return null
  let title: string | null = null
  const from = skipGap(line, end)
  if (!isLineEnd(line, from)) {
    // A title needs a space or tab before it.
    if (from === end) return null
    const opener = line[from]
    if (opener !== '"' && opener !== "'" && opener !== '(') return null
    const titleEnd =
      opener === '(' ? delimited(line, from + 1, ')', '(') : delimited(line, from + 1, opener, null)
    if (titleEnd === -1 || !isLineEnd(line, skipGap(line, titleEnd + 1))) return null
    title = line.slice(from + 1, titleEnd)
    end = titleEnd + 1
  }
  return {
    label,
    raw: line.slice(urlStart, urlEnd),
    title,
    url: { start: offset + urlStart, end: offset + urlEnd },
    start: offset + open,
    end: offset + end,
  }
}

const isGap = (c: string | undefined): boolean => c === ' ' || c === '\t'

/** The index past the spaces and tabs from `from`. */
function skipGap(line: string, from: number): number {
  let at = from
  while (isGap(line[at])) at++
  return at
}

/** Whether `line` ends at `at`. A `\r` there is the rest of a CRLF line break. */
function isLineEnd(line: string, at: number): boolean {
  return at >= line.length || (at === line.length - 1 && line[at] === '\r')
}

/**
 * Where a line's text starts: past its spaces and tabs, `>` markers, and the
 * list markers that a space or tab follows.
 */
function textStart(line: string): number {
  let at = 0
  for (;;) {
    const c = line[at]
    if (isGap(c) || c === '>') {
      at++
    } else if ((c === '-' || c === '*' || c === '+') && isGap(line[at + 1])) {
      at += 2
    } else {
      let marker = at
      while (marker < at + 10 && isDigit(line.charCodeAt(marker))) marker++
      const digits = marker - at
      const delimiter = line[marker]
      if (digits === 0 || digits > 9 || (delimiter !== '.' && delimiter !== ')')) return at
      if (!isGap(line[marker + 1])) return at
      at = marker + 2
    }
  }
}

const isDigit = (unit: number): boolean => unit >= 0x30 && unit <= 0x39

/**
 * The index of the first unescaped `close` in `line` at or after `from`, or -1
 * when there is none or an unescaped `refused` comes before it.
 */
function delimited(line: string, from: number, close: string, refused: string | null): number {
  for (let at = from; at < line.length; at++) {
    const c = line[at]
    if (c === close) return at
    if (c === refused) return -1
    if (c === '\\') at++
  }
  return -1
}

/**
 * Where the unbracketed URL at `from` ends: at the first whitespace or the end
 * of the line. -1 when its unescaped parentheses do not balance.
 */
function bareUrlEnd(line: string, from: number): number {
  let depth = 0
  let at = from
  for (; at < line.length && !isSpaceUnit(line.charCodeAt(at)); at++) {
    const c = line[at]
    if (c === '\\' && at + 1 < line.length && !isSpaceUnit(line.charCodeAt(at + 1))) at++
    else if (c === '(') depth++
    else if (c === ')' && --depth < 0) return -1
  }
  return depth === 0 ? at : -1
}
