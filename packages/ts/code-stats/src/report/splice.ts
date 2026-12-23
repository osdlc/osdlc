import { fenceAfter } from '../scan/kinds.ts'

/** A generated block's markers, and the heading it goes under when a body lacks it. */
export interface MarkedSection {
  start: string
  end: string
  heading: string
}

/**
 * The markers and heading of the statistics block of a PR description.
 */
export const STATS_SECTION: MarkedSection = {
  start: '<!-- code-stats:start -->',
  end: '<!-- code-stats:end -->',
  heading: '## Change statistics',
}
/** A whole-line HTML comment, the shape tools use for machine-read footers. */
const COMMENT_LINE = /^<!--.*-->\s*$/

/** A line that opens an HTML comment. */
const COMMENT_OPEN = /^ {0,3}<!--/

/**
 * Offsets of lines that are exactly `marker` (a trailing `\r` allowed) outside
 * fenced code, and the line that closes a fence or an HTML comment still open
 * at the end, `''` for none, and the index of the last line that goes on with
 * a comment an earlier line opened, -1 for none. Inside an HTML
 * comment, such as a template's instructions, a fence opens nothing and a
 * heading is none; a marker that is itself a comment ends the one around it.
 */
function markerLines(
  body: string,
  marker: string,
): { at: number[]; closing: string; continued: number } {
  const at: number[] = []
  let fence = ''
  let inComment = false
  let offset = 0
  let continued = -1
  const isComment = COMMENT_OPEN.test(marker)
  for (const [i, line] of body.split('\n').entries()) {
    if (inComment) continued = i
    const wasFenced = fence !== ''
    const hidden = wasFenced || (inComment && !isComment)
    if (!wasFenced && (inComment || COMMENT_OPEN.test(line))) inComment = !line.includes('-->')
    else fence = fenceAfter(fence, line)
    if (!hidden && line.replace(/\r$/, '') === marker) at.push(offset)
    offset += line.length + 1
  }
  return { at, closing: inComment ? '-->' : fence, continued }
}

/** A line this package writes: one of its block markers. Never a footer to keep below a new block. */
const OWN_MARKER = /^<!-- code-stats:/

/**
 * Puts a rendered block into a PR body and touches nothing else.
 *
 * A marked block already there is replaced in place: an end marker on its
 * own line paired with the nearest start marker above it, outside fenced
 * code, so a quoted marker or an orphaned start is never paired. A body with
 * the section's heading but no block gets the block under that heading.
 * Otherwise the heading and the block go before any trailing HTML-comment
 * lines (footers other tools read, but not this package's own markers), which
 * stay last byte for byte, or at the end. A body that ends inside an unclosed
 * fence or HTML comment has it closed first, so the section renders and is
 * found again. A body written with CRLF line ends keeps them. Splicing the same
 * block twice gives the same body.
 */
export function spliceSection(body: string, block: string, section: MarkedSection): string {
  if (body.includes('\r\n')) {
    return spliceLf(body.replace(/\r\n/g, '\n'), block, section).replace(/\n/g, '\r\n')
  }
  return spliceLf(body, block, section)
}

function spliceLf(body: string, block: string, section: MarkedSection): string {
  const starts = markerLines(body, section.start).at
  const ends = markerLines(body, section.end)
  for (const end of ends.at) {
    const start = starts.filter((s) => s < end).at(-1)
    if (start !== undefined) {
      return body.slice(0, start) + block + body.slice(end + section.end.length)
    }
  }
  const heading = markerLines(body, section.heading).at[0]
  if (heading !== undefined) {
    const lineEnd = body.indexOf('\n', heading)
    const at = lineEnd < 0 ? body.length : lineEnd
    return `${body.slice(0, at)}\n\n${block}${lineEnd < 0 ? '\n' : body.slice(at)}`
  }

  const text = `${section.heading}\n\n${block}`
  if (ends.closing !== '') return `${body.trimEnd()}\n${ends.closing}\n\n${text}\n`
  const lines = body.split('\n')
  let last = lines.length - 1
  while (last >= 0 && lines[last]!.trim() === '') last -= 1
  let footer = last + 1
  while (
    footer - 1 > ends.continued &&
    COMMENT_LINE.test(lines[footer - 1]!) &&
    !OWN_MARKER.test(lines[footer - 1]!)
  ) {
    footer -= 1
  }
  if (footer <= last) {
    const head = lines.slice(0, footer).join('\n').trimEnd()
    const tail = lines.slice(footer).join('\n')
    return head === '' ? `${text}\n\n${tail}` : `${head}\n\n${text}\n\n${tail}`
  }
  const trimmed = body.trimEnd()
  return trimmed === '' ? `${text}\n` : `${trimmed}\n\n${text}\n`
}
