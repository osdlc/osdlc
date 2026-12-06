/**
 * The splice: where a rendered value goes, and what a removed entry takes
 * with it. A port of the Rust crate's `splice.rs` helpers.
 */
import { assignment } from './render.ts'
import type { KeySpan, Range } from './spans.ts'
import { lineStart, splitWhitespace, trim } from './text.ts'
import type { YamlValue } from './value.ts'

/** The emitter's always-LF text in the document's line ending. */
export const applyEol = (text: string, eol: string): string =>
  eol === '\n' ? text : text.split('\n').join(eol)

/** A value rendered as everything after its key's `:`, in the document's line ending. */
export const valueAssignment = (value: YamlValue, keyIndent: string, eol: string): string =>
  applyEol(assignment(value, keyIndent), eol)

/** A replacement: the range of the source it replaces, and the new text. */
export interface Splice {
  readonly range: Range
  readonly text: string
}

/** The range an assignment for `span` replaces, starting past the `:`, and its text. */
export const valueEdit = (src: string, span: KeySpan, text: string): Splice =>
  fitAssignment(
    src,
    { start: span.assignEnd, end: Math.max(span.valueRange.end, span.assignEnd) },
    text,
    false,
  )

/**
 * {@link valueEdit} for a sequence item: `text` follows `- `, and may start a
 * compact collection whose first line is a place for a comment.
 */
export const itemEdit = (src: string, span: KeySpan, text: string): Splice =>
  fitAssignment(
    src,
    { start: span.assignEnd, end: Math.max(span.valueRange.end, span.assignEnd) },
    text,
    true,
  )

/**
 * Where a rendered assignment goes, widened when needed. A block value (an
 * empty first line, or one that ends in a block scalar header) cannot keep the
 * text after the old value on its line, a trailing comment: it would become
 * content. That text moves to the end of the first line instead.
 */
function fitAssignment(src: string, range: Range, text: string, compact: boolean): Splice {
  const nl = text.indexOf('\n')
  if (nl < 0) return { range, text }
  let head = text.slice(0, nl)
  const rest = text.slice(nl + 1)
  let eol = '\n'
  if (head.endsWith('\r')) {
    head = head.slice(0, -1)
    eol = '\r\n'
  }
  if (!(opensABlock(head) || (compact && opensCompactBlock(head)))) return { range, text }
  const brk = src.slice(range.end).search(/[\r\n]/)
  const lineEnd = brk < 0 ? src.length : range.end + brk
  const tail = src.slice(range.end, lineEnd)
  // Trailing spaces alone are dropped: kept, they would end the new value's last line.
  if (trim(tail) === '') return { range: { start: range.start, end: lineEnd }, text }
  return { range: { start: range.start, end: lineEnd }, text: `${head}${tail}${eol}${rest}` }
}

/**
 * Whether an assignment's first line opens a block: it is empty, or it is a
 * block scalar header (tags and anchors, then one `[|>][-+1-9]*` token) before
 * any comment.
 */
export function opensABlock(head: string): boolean {
  let codeEnd = head.length
  for (let i = 1; i < head.length; i++) {
    if (head[i] === '#' && (head[i - 1] === ' ' || head[i - 1] === '\t')) {
      codeEnd = i
      break
    }
  }
  const tokens = splitWhitespace(head.slice(0, codeEnd))
  const last = tokens.pop()
  if (last === undefined) return true
  return tokens.every((t) => t.startsWith('!') || t.startsWith('&')) && /^[|>][-+1-9]*$/.test(last)
}

/** Whether the first line of an item's text opens a block under its first key: `a:`, or `a: |`. */
function opensCompactBlock(headIn: string): boolean {
  if (headIn.startsWith('"') || headIn.startsWith("'")) return false
  const head = headIn.replace(
    /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/,
    '',
  )
  if (head.endsWith(':')) return true
  const cut = head.lastIndexOf(': ')
  return cut >= 0 && opensABlock(head.slice(cut + 2))
}

/** The leading blanks of the line `pos` is on. */
export function lineIndent(src: string, pos: number): string {
  return /^[ \t]*/.exec(src.slice(lineStart(src, pos)))?.[0] ?? ''
}

/**
 * `src` with the whole lines of one entry cut out: from the start of the
 * key's line to the end of the value's last line, so a trailing comment goes
 * too, and comment lines above the key stay.
 */
export function withoutEntry(src: string, span: KeySpan): string {
  const start = lineStart(src, span.keyRange.start)
  const after = Math.max(span.valueRange.end, span.keyRange.end)
  const nl = src.indexOf('\n', after)
  const end = nl < 0 ? src.length : nl + 1
  return src.slice(0, start) + src.slice(end)
}
