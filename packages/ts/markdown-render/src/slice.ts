/**
 * Source slicing for partial transclusion: `![[Note#Heading]]` and
 * `![[Note#^block-id]]` embed a *piece* of a note.
 *
 * Slicing happens on the markdown source, before parsing, which is both the
 * cheap thing and the correct one — a heading section is a source range, and
 * re-rendering the slice keeps every dialect feature working inside it.
 *
 * Every slicer expects a note body with frontmatter already removed. A leading
 * `---` line is a thematic break and stays content.
 */

import { BLOCK_ID_RE, STANDALONE_BLOCK_ID_RE } from './plugins/block-ids.ts'

/**
 * An ATX heading: up to three spaces of indent (four is code), then the `#`
 * run. An optional closing `#` run counts only after a space or tab, per
 * CommonMark.
 */
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*(?:(?<=[ \t])#+[ \t]*)?$/
/** The `===` / `---` line under a setext heading. */
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/

/** A line that opens a list item. */
const LIST_ITEM_START = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/

/**
 * A line that opens a list item or a block quote. A setext underline cannot
 * follow one, so `- item` over `---` is a list and a thematic break.
 */
const CONTAINER_START = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|>)/

/** A line that opens a footnote definition. */
const FOOTNOTE_START = /^ {0,3}\[\^[^\]\s]+\]:/

/** A link definition on one line: `[label]: url`. */
const LINK_DEFINITION = /^ {0,3}\[(?!\^)[^\][]+\]:[ \t]*\S+[ \t]*$/

/** A `***`, `---` or `___` thematic break. */
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** A line that opens a block of its own, and so ends a paragraph above it. */
const BLOCK_START = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|<)/

/** A block quote's `>` marker. */
const QUOTE_MARKER = /^ {0,3}> ?/

/** A line that opens containers, a task, a callout or a heading and holds no text. */
const MARKERS_ONLY =
  /^[ \t]*(?:>[ \t]*)*(?:\[![\w-]+\][-+]?[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]*(?:\[[ xX]\][ \t]*)?|#{1,6}[ \t]*)?$/

/** A line that opens a task and holds no text. */
const TASK_BOX = /^(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)+\[[ xX]\]$/

/** The `[!type]` that opens a callout, on a line past its `>`. */
const CALLOUT_START = /^[ \t]*\[![\w-]+\]/

/** Does `line` hold a `^id` and otherwise only what opens a container or a heading? */
function isBareMarker(line: string): boolean {
  return BLOCK_ID_RE.test(line) && MARKERS_ONLY.test(line.replace(BLOCK_ID_RE, ''))
}

/** `line` past every `>` it opens with. */
function unquoted(line: string): string {
  let rest = line
  while (QUOTE_MARKER.test(rest)) rest = rest.replace(QUOTE_MARKER, '')
  return rest
}

/** A line of list markers and nothing else. */
const EMPTY_ITEM = /^(?:(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$))+$/

/** A list item opener: indent, marker (an ordered one's number), then its content. */
const LIST_ITEM = /^( {0,3})([-+*]|(\d{1,9})[.)])(?:([ \t]+)(.*))?$/

/** A fenced-code delimiter: up to three spaces, then three or more ` or ~. */
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/**
 * Which lines sit inside a fenced code block, the delimiters themselves
 * included.
 *
 * Slicing has no parser to ask, and both markers it looks for are ordinary
 * characters inside a fence. A `# install deps` comment in a ```bash block read
 * as a heading and truncated the section mid-fence, handing the embed an
 * unterminated fence and silently dropping the rest; a line ending in `^id`
 * inside a fence claimed a block reference that belongs elsewhere. One
 * line-level pass is all the fence-awareness the slicers need.
 *
 * CommonMark's rules, as far as they matter here: a closing fence uses the
 * same character as its opener, is at least as long, and carries no info
 * string — which is what lets a ```` ```` ```` block contain a ``` one.
 */
function fencedLines(lines: string[]): boolean[] {
  return fenceStarts(lines).map((start) => start >= 0)
}

/**
 * For each line inside a fence (see {@link fencedLines}), the index of that
 * fence's opening delimiter; -1 outside every fence. Two fences can touch with
 * no line between them, so "fenced" alone does not say where one begins.
 */
function fenceStarts(lines: string[]): number[] {
  const starts = new Array<number>(lines.length).fill(-1)
  let open: { char: string; length: number; at: number } | null = null

  for (const [i, line] of lines.entries()) {
    const match = CODE_FENCE.exec(line)
    const marker = match?.[1] ?? ''
    const info = match?.[2] ?? ''
    const char = marker[0]
    if (!open) {
      // A backtick fence's info string may not itself contain a backtick.
      if (match && char && !(char === '`' && info.includes('`'))) {
        open = { char, length: marker.length, at: i }
        starts[i] = i
      }
      continue
    }
    starts[i] = open.at
    if (match && marker[0] === open.char && marker.length >= open.length && !info.trim()) {
      open = null
    }
  }
  return starts
}

/** Four columns of indent: an indented code line, outside a container. */
const INDENTED_CODE = /^(?: {4}| {0,3}\t)/

/**
 * The line that opens a raw HTML block (CommonMark types 1-7): `<!`, `<?`, a
 * block-level tag such as `<div>` or `</pre>`, or any other tag only when it
 * is the whole line. `<b>Note</b> text` is a paragraph.
 */
const HTML_BLOCK_START = new RegExp(
  '^ {0,3}<(?:[!?]|/?(?:script|pre|style|textarea|address|article|aside|base|basefont|' +
    'blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|' +
    'figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|' +
    'li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|' +
    'summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\\s>]|/>|$))',
  'i',
)
/** A CommonMark type 7 HTML block line: one open or closing tag, alone on its line. */
const HTML_TAG_LINE = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>\s*$/

/**
 * An inline HTML tag or comment. A tag name runs to a space, `/` or `>`, so an
 * autolink (`<https://…>`), whose label IS text, does not match. A tag's
 * attributes stop at the next `<` as well as `>`, so a long line of unclosed
 * `<a ` costs linear time, not quadratic.
 */
const INLINE_HTML = /<\/?[A-Za-z][A-Za-z0-9-]*(?:[\s/][^<>]*)?>|<!--(?:(?!-->)[^<])*-->/g

/** A GFM table delimiter row: `| - | :-: |`. It needs a pipe, or it is a setext underline. */
const TABLE_DELIMITER = /^ {0,3}(?=[^|]*\|)\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

/** The cells of a table row: split on unescaped pipes, outer pipes dropped. */
function tableCells(line: string): number {
  const inner = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return inner.split(/(?<!\\)\|/).length
}

/**
 * Which lines are rows of a GFM table: a header row, a delimiter row with as
 * many cells, and every line after them up to a blank line or the start of
 * another block. A `^id` line right under a table is a row, not a marker.
 */
function tableLines(lines: string[], fenced: boolean[]): boolean[] {
  const rows = Array.from({ length: lines.length }, () => false)
  for (let i = 1; i < lines.length; i++) {
    const header = lines[i - 1] ?? ''
    const delimiter = lines[i] ?? ''
    if (fenced[i] || fenced[i - 1] || !header.includes('|') || !TABLE_DELIMITER.test(delimiter)) {
      continue
    }
    if (CONTAINER_START.test(delimiter) || tableCells(header) !== tableCells(delimiter)) continue
    rows[i - 1] = rows[i] = true
    let k = i + 1
    for (; k < lines.length; k++) {
      const line = lines[k] ?? ''
      if (fenced[k] || !line.trim() || BLOCK_START.test(line) || CONTAINER_START.test(line)) break
      if (THEMATIC_BREAK.test(line)) break
      rows[k] = true
    }
    i = k
  }
  return rows
}

/** An ATX heading line, the empty `#` heading included. */
const ATX_START = /^ {0,3}#{1,6}(?:[ \t]|$)/

/**
 * Whether a line is indented code, raw HTML or neither. `lazy html` is a lone
 * tag that is in the quote or item above it, though nothing on the line says so.
 */
type NonText = 'code' | 'html' | 'lazy html' | null

/** What {@link readBlocks} says of each line. */
interface Blocks {
  /**
   * Indented code or raw HTML: markdown that never becomes an mdast `text`
   * node, so a `%%` on it is not a comment marker.
   */
  nonText: NonText[]
  /** The column the text of the innermost open list item starts at, or 0. */
  itemColumn: number[]
  /** Does the line end in a quote's paragraph, its lazy lines with no `>` included? */
  quoteText: boolean[]
  /** Does the line leave a paragraph open, which the next one can go on with? */
  openText: boolean[]
}

/**
 * Which lines are indented code or raw HTML, and which list item each is in.
 * `tableRow` is what {@link tableLines} gives.
 *
 * An approximation of CommonMark, as the slicers are: indented code needs no
 * paragraph open above it — a blank line, a fence, a heading, a thematic break,
 * an empty list item or another code line. In a list item it is indented four
 * more than the item's text, and in a footnote definition there is none, since
 * an indented line there is paragraph text. An HTML block of types 1-6 may
 * interrupt a paragraph; a type 7 one needs a break above it, or a paragraph of
 * a quote or an item that it is not in. It runs to the next blank line; an
 * `<!--` one runs to its `-->`. Either ends with the list item that holds it, at
 * a line indented less than the item's text.
 */
function readBlocks(lines: string[], fenced: boolean[], tableRow: boolean[]): Blocks {
  const nonText = Array.from({ length: lines.length }, (): NonText => null)
  const itemColumn: number[] = []
  const quoteText = Array.from({ length: lines.length }, () => false)
  const openText = Array.from({ length: lines.length }, () => false)
  const items = openItems()
  let column = 0
  let inFootnote = false
  /** Does the line above open a footnote definition? */
  let underFootnote = false
  /** Is no paragraph open for the next line to go on with? */
  let afterBreak: boolean = true
  /** Does the line above open a list item and hold nothing else? */
  let underEmptyItem = false
  /** Does indented code above keep an item that cannot interrupt a paragraph from opening? */
  let underCode = false
  /** Is the next line with text the first one out of a list or a quote? */
  let leavesContainer = false
  let html: 'blank' | 'comment' | null = null
  /** The column of the item text that holds the open HTML block, or 0. */
  let htmlColumn = 0

  for (const [i, line] of lines.entries()) {
    const blank = !line.trim()
    const indent = indentOf(line)
    const underQuote = quoteText[i - 1] ?? false
    if (html && !blank && indent < htmlColumn) html = null
    if (html) {
      if (html === 'blank' && blank) html = null
      else nonText[i] = 'html'
      if (html === 'comment' && line.includes('-->')) html = null
      itemColumn[i] = column
      continue
    }
    if (blank || fenced[i]) {
      // An item that starts with a blank line ends at a second one.
      if (blank && underEmptyItem) {
        column = items.close()
        leavesContainer = !column
      } else if (lines[i - 1]?.trim()) leavesContainer = false
      // A fence closes the items it is indented less than.
      if (fenced[i] && !fenced[i - 1]) column = items.read(' '.repeat(indent), true)
      if (!blank) underCode = leavesContainer = false
      underEmptyItem = false
      afterBreak = true
      itemColumn[i] = column
      continue
    }
    if (afterBreak) {
      if (indent < column) underCode = false
      column = items.read(' '.repeat(indent), true)
    }
    if (afterBreak && indent >= column + 4 && (column || !inFootnote)) {
      // The parser lets fewer items open below code, but not when the code is a
      // single line that is the first one out of a quote or a list.
      underCode = !leavesContainer
      leavesContainer = underEmptyItem = false
      nonText[i] = 'code'
      itemColumn[i] = column
      continue
    }

    const isOutside = underQuote || indent < column
    if (HTML_BLOCK_START.test(line) || ((afterBreak || isOutside) && HTML_TAG_LINE.test(line))) {
      nonText[i] = 'html'
      const comment = /^ {0,3}<!--/.test(line)
      if (!(comment && line.includes('-->'))) html = comment ? 'comment' : 'blank'
      // A lone tag right under a quote's or an item's paragraph is in the quote
      // or item, and ends with it.
      if (!HTML_BLOCK_START.test(line) && !afterBreak) {
        nonText[i] = 'lazy html'
        htmlColumn = underQuote ? Infinity : column
      } else {
        htmlColumn = column = items.read(' '.repeat(indent), true)
        if (!indent) inFootnote = false
      }
      underCode = underEmptyItem = false
      leavesContainer = nonText[i] === 'lazy html' && underQuote
      afterBreak = true
      itemColumn[i] = column
      continue
    }

    const text = itemText(line, column)
    const quoted = QUOTE_MARKER.test(line)
    // A table or `===` right under a quote's or an item's paragraph, and not in
    // the quote or item, is more of that paragraph.
    const isTable: boolean = !!tableRow[i] && (afterBreak || !isOutside)
    const isUnderline: boolean = !afterBreak && !isOutside && SETEXT_UNDERLINE.test(text)
    const isBlock: boolean =
      isUnderline || isTable || ATX_START.test(text) || THEMATIC_BREAK.test(text)
    // Four more than the quote's own indent is no item, but more of its paragraph.
    const isLazy = underQuote && indent >= column + 4
    const isFootnote = FOOTNOTE_START.test(line)
    if (isFootnote) inFootnote = true
    else if ((afterBreak || isBlock) && !indent) inFootnote = false
    // The paragraph of a quote or a footnote is its own, so an item can open below.
    const starts = afterBreak || underQuote || underFootnote || isBlock || quoted || isFootnote
    underFootnote = isFootnote
    const above = column
    const canOpen: boolean = afterBreak && !underCode
    column = items.read(isBlock || isLazy ? ' '.repeat(indent) : line, starts, underCode)
    underEmptyItem = isEmptyItem(line, column)
    if (quoted) {
      const content = unquoted(line).trim()
      // A marker alone is an item, or more of the paragraph above.
      const previous = unquoted(lines[i - 1] ?? '').trim()
      const underItem =
        QUOTE_MARKER.test(lines[i - 1] ?? '') &&
        LIST_ITEM_START.test(previous) &&
        !(underQuote && EMPTY_ITEM.test(previous))
      const isItem: boolean = EMPTY_ITEM.test(content) && (canOpen || indent < above || underItem)
      quoteText[i] = !(
        !content ||
        isItem ||
        (underQuote && SETEXT_UNDERLINE.test(content)) ||
        ATX_START.test(content) ||
        THEMATIC_BREAK.test(content) ||
        CODE_FENCE.test(content)
      )
    } else quoteText[i] = underQuote && !isBlock && !isFootnote && !opensItem(line, column)
    underCode = false
    leavesContainer = quoted
    // `- # H` holds a heading, which nothing goes on with.
    const holdsHeading = opensItem(line, column) && ATX_START.test(untabbed(line).slice(column))
    afterBreak = isBlock || underEmptyItem || holdsHeading || (quoted && !quoteText[i])
    openText[i] = !afterBreak
    itemColumn[i] = column
  }
  return { nonText, itemColumn, quoteText, openText }
}

/**
 * `line` with each inline code span blanked out. A span opens on a run of
 * backticks and closes on the next run of the same length; a run with no
 * partner is literal backticks. Each run is visited once and each length
 * keeps a queue of where its runs are, so a line of thousands of backticks
 * costs linear time — a backtracking regex for the same rule took seconds.
 */
function maskCodeSpans(line: string): string {
  const runs: Array<{ start: number; length: number }> = []
  for (const match of line.matchAll(/`+/g)) {
    runs.push({ start: match.index, length: match[0].length })
  }
  const byLength = new Map<number, number[]>()
  for (const [k, run] of runs.entries()) {
    const queue = byLength.get(run.length) ?? []
    queue.push(k)
    byLength.set(run.length, queue)
  }
  const cursor = new Map<number, number>()
  let masked = ''
  let from = 0
  for (let k = 0; k < runs.length; k++) {
    const open = runs[k] as { start: number; length: number }
    if (open.start < from) continue
    const queue = byLength.get(open.length) ?? []
    let at = cursor.get(open.length) ?? 0
    while (at < queue.length && (queue[at] as number) <= k) at++
    cursor.set(open.length, at)
    const partner = queue[at]
    if (partner === undefined) continue
    const close = runs[partner] as { start: number; length: number }
    const end = close.start + close.length
    masked += line.slice(from, open.start) + ' '.repeat(end - open.start)
    from = end
    k = partner
  }
  return masked + line.slice(from)
}

/** How each line sits relative to a `%%` comment. */
interface Commented {
  /**
   * The line lies wholly inside a comment — it opens inside one and holds no
   * marker — so a heading on it is not rendered. A heading line that closes
   * the comment keeps its tail, and renders.
   */
  hidden: boolean[]
  /** The line closes inside a comment, so a trailing `^id` on it is not rendered. */
  ends: boolean[]
}

/**
 * Which lines a `%%…%%` comment covers, the way `plugins/comments.ts` reads
 * them: `%%` is a document-level delimiter that runs across blocks, and an
 * unclosed one runs to the end. Only `text` nodes carry one, so a marker
 * inside a fence, indented code, raw HTML, inline code or escaped (`\%%`
 * escapes the first `%`) opens nothing.
 */
function commentedLines(lines: string[], fenced: boolean[], nonText: NonText[]): Commented {
  const hidden = Array.from({ length: lines.length }, () => false)
  const ends = Array.from({ length: lines.length }, () => false)
  let inside = false
  for (const [i, line] of lines.entries()) {
    let markers = 0
    if (!fenced[i] && !nonText[i]) {
      const prose = maskCodeSpans(
        line
          .replace(INLINE_HTML, (tag) => ' '.repeat(tag.length))
          .replace(/\\[\p{P}\p{S}]/gu, '  '),
      )

      markers = prose.split('%%').length - 1
    }
    hidden[i] = inside && !markers
    if (markers % 2) inside = !inside
    ends[i] = inside
  }
  return { hidden, ends }
}

/**
 * The source's lines. Split on CRLF and lone CR as well as LF, the endings
 * remark accepts: a kept `\r` matches none of the line regexes here, so a
 * CRLF note sliced to nothing. A leading byte order mark goes too, as the
 * parser drops it: kept, it hid a heading on the first line.
 */
function splitLines(markdown: string): string[] {
  return markdown.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
}

/** The source's first line ending, which a slice is joined back with. */
function lineEnding(markdown: string): string {
  return /\r\n?|\n/.exec(markdown)?.[0] ?? '\n'
}

/** Does `line` open a fence? A backtick fence's info string holds no backtick. */
function opensFence(line: string): boolean {
  const match = CODE_FENCE.exec(line)
  return !!match && !(match[1]?.startsWith('`') && match[2]?.includes('`'))
}

/**
 * Whether `next` ends the block `line` closes, so a `^id` at the end of `line`
 * ends that block's last text run — the only inline place `remarkBlockIds`
 * takes one. A line that merely continues the paragraph (soft-wrapped, or a
 * lazy continuation) leaves the marker mid-paragraph, as literal text. Inside
 * a quote, the next line is read past the `>`s the two lines share. Inside a
 * list item, `inItem`, a block is one at any indent.
 */
function endsBlock(line: string, next: string | undefined, inItem: boolean): boolean {
  if (next === undefined) return true
  let current = line
  let following = next
  while (QUOTE_MARKER.test(current) && QUOTE_MARKER.test(following)) {
    current = current.replace(QUOTE_MARKER, '')
    following = following.replace(QUOTE_MARKER, '')
  }
  // An underline at the margin does not reach into a quote or an item.
  if (SETEXT_UNDERLINE.test(following) && !CONTAINER_START.test(current)) return true
  if (inItem) following = following.trimStart()
  return (
    !following.trim() ||
    ATX_START.test(following) ||
    HTML_BLOCK_START.test(following) ||
    CONTAINER_START.test(following) ||
    opensFence(following) ||
    FOOTNOTE_START.test(following) ||
    THEMATIC_BREAK.test(following)
  )
}

interface Heading {
  index: number
  /** The first line of the heading; differs from `index` for a multi-line setext title. */
  first: number
  depth: number
  title: string
  setext: boolean
}

/**
 * Which lines belong to a list item, its later paragraphs included. Outside a
 * quote `columns` says so. In one, an item runs from the line that opens it to
 * the next one at the margin after an empty line, or that is a heading or a
 * thematic break, and the quote's lazy lines are in it when the line above is.
 */
function itemLines(
  lines: string[],
  headingStart: ReadonlyMap<number, number>,
  { itemColumn, quoteText }: Blocks,
): boolean[] {
  let inside = false
  let blank = true
  return lines.map((raw, i) => {
    if (!QUOTE_MARKER.test(raw)) return quoteText[i] ? inside : !!itemColumn[i]
    if (!QUOTE_MARKER.test(lines[i - 1] ?? '')) inside = false
    const line = unquoted(raw)
    const rule = THEMATIC_BREAK.test(line)
    if (LIST_ITEM_START.test(line) && !rule) inside = true
    else if (/^[^ \t]/.test(line) && (blank || rule || headingStart.has(i))) inside = false
    blank = !line.trim() || headingStart.has(i) || rule
    return inside
  })
}

/** Where a list item's content starts, or `undefined` when `line` opens none. */
function listItemContent(line: string): number | undefined {
  const item = LIST_ITEM.exec(line)
  if (!item) return undefined
  const lead = (item[1] ?? '').length + (item[2] ?? '').length
  const gap = (item[4] ?? '').length
  // An empty item, or one whose content is indented code, starts one past the marker.
  return !item[5]?.trim() || gap > 4 ? lead + 1 : lead + gap
}

/** The column the text of `line` starts at; a tab runs to the next multiple of four. */
function indentOf(line: string): number {
  return untabbed(line).search(/[^ ]|$/)
}

/** The indent and list markers a line opens with. */
const LINE_LEAD = /^(?:[ \t]*(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*[ \t]*/

/** `line` with the tabs in its indent and after its list markers as spaces. */
function untabbed(line: string): string {
  const [lead = ''] = LINE_LEAD.exec(line) ?? []
  if (!lead.includes('\t')) return line
  let spaced = ''
  for (const char of lead) spaced += char === '\t' ? ' '.repeat(4 - (spaced.length % 4)) : char
  return spaced + line.slice(lead.length)
}

/** More items than this opened on one line (`- - - a`) are not followed. */
const MAX_ITEMS_ON_A_LINE = 8

/** `line` past the indent of an item whose text starts at `column`. */
function itemText(line: string, column: number): string {
  return untabbed(line).slice(Math.min(column, indentOf(line)))
}

/**
 * Does `line` open a list item, when the text of the innermost item open after
 * it starts at `column`?
 */
function opensItem(line: string, column: number): boolean {
  return column > indentOf(line) && LIST_ITEM.test(untabbed(line).trimStart())
}

/** Does `line` open list items, as {@link opensItem} says, and hold nothing else? */
function isEmptyItem(line: string, column: number): boolean {
  return opensItem(line, column) && !untabbed(line).slice(column).trim()
}

/** The list items open while reading a source line by line, by the column their text starts at. */
interface OpenItems {
  /**
   * Read `line`, and return the column of the innermost item open after it, or
   * 0. A line that `starts` a block closes the items it is indented less than;
   * any other line is lazy text, unless it opens an item. `afterCode` says that
   * the block above is indented code.
   */
  read(line: string, starts: boolean, afterCode?: boolean): number
  /** Close the innermost, and return the column of the one around it, or 0. */
  close(): number
}

function openItems(): OpenItems {
  const columns: number[] = []
  return {
    read(source, starts, afterCode = false) {
      const opened: number[] = []
      const line = untabbed(source)
      let column = indentOf(line)
      const rest = line.slice(column)
      // In a paragraph of the open item, or right under indented code, only some
      // markers open an item, and none does indented four or more. The same goes
      // for the markers after the first on the line.
      const past = column - (columns.at(-1) ?? 0)
      const inText = (afterCode || !starts) && past >= 0
      const itemContent = (text: string) =>
        inText && !interruptsParagraph(text) ? undefined : listItemContent(text)
      const opensNone = (inText && past > 3) || THEMATIC_BREAK.test(rest)
      let content = opensNone ? undefined : itemContent(rest)
      if (starts || content !== undefined) {
        while ((columns.at(-1) ?? 0) > column) columns.pop()
      }
      while (content !== undefined && opened.length < MAX_ITEMS_ON_A_LINE) {
        column += content
        opened.push(column)
        content = itemContent(line.slice(column))
      }
      columns.push(...opened)
      return columns.at(-1) ?? 0
    },
    close() {
      columns.pop()
      return columns.at(-1) ?? 0
    },
  }
}

/**
 * Whether `line` starts a new block even directly under paragraph text. A list
 * item does only when it has content and, if ordered, is numbered 1.
 */
function interruptsParagraph(line: string): boolean {
  if (QUOTE_MARKER.test(line)) return true
  const item = LIST_ITEM.exec(line)
  return !!item?.[5]?.trim() && (item[3] === undefined || item[3] === '1')
}

/**
 * Every heading in the source, ATX and setext alike,
 * skipping fences, indented code, raw HTML blocks and `%%` comments. A setext
 * heading's `index` is its title line; the underline below it belongs to the
 * section the same way the `#` line does.
 */
function headings(lines: string[], fenced: boolean[]): Heading[] {
  const found: Heading[] = []
  const tableRow = tableLines(lines, fenced)
  const { nonText, itemColumn, quoteText } = readBlocks(lines, fenced, tableRow)
  const commented = commentedLines(lines, fenced, nonText).hidden
  /** The line after the last heading. */
  let first = 0
  /** The first line of the paragraph whose last line is `i`. */
  const paragraphStart = (i: number): number => {
    let start = i
    while (start > first) {
      const line = lines[start] ?? ''
      if (QUOTE_MARKER.test(line) || FOOTNOTE_START.test(line)) break
      if (opensItem(line, itemColumn[start] ?? 0)) break
      const at = start - 1
      const above = lines[at] ?? ''
      if (fenced[at] || nonText[at] || !above.trim()) break
      if (QUOTE_MARKER.test(above) && !quoteText[at]) break
      const aboveText = itemText(above, itemColumn[at] ?? 0)
      if (ATX_HEADING.test(aboveText) || THEMATIC_BREAK.test(aboveText)) break
      // An empty item has no paragraph for this line to continue.
      if (isEmptyItem(above, itemColumn[at] ?? 0)) break
      start--
    }
    return start
  }
  for (let i = 0; i < lines.length; i++) {
    // `---` right under a table's last row is a thematic break, not an underline.
    if (fenced[i] || nonText[i] || tableRow[i]) continue
    const line = lines[i] ?? ''
    const column = itemColumn[i] ?? 0
    const atx = ATX_HEADING.exec(itemText(line, column))
    const hashes = atx?.[1]
    if (atx && hashes !== undefined) {
      const title = atx[2] ?? ''
      if (!commented[i]) {
        found.push({ index: i, first: i, depth: hashes.length, title, setext: false })
      }
      first = i + 1
      continue
    }
    // Setext: a paragraph line with an underline beneath it. The line above the
    // underline has to hold paragraph text — `---` under a blank line or another
    // thematic break is a thematic break, not a heading.
    const under = lines[i + 1]
    if (!line.trim() || under === undefined || fenced[i + 1]) continue
    if (!SETEXT_UNDERLINE.test(itemText(under, column))) continue
    if (THEMATIC_BREAK.test(itemText(line, column))) continue
    // `-` over an indented `---` is an item that holds a thematic break.
    if (isEmptyItem(line, column)) continue
    // An underline cannot continue a block quote, nor a list item unless it is
    // indented to the item's content: `- y` over `---` is a list and a
    // thematic break, but `- y` over `  ---` is an h2 inside the item.
    const start = paragraphStart(i)
    const opener = lines[start] ?? ''
    // Link definitions a paragraph opens with are not text.
    let textStart = start
    while (textStart <= i && LINK_DEFINITION.test(lines[textStart] ?? '')) textStart++
    if (textStart > i || QUOTE_MARKER.test(opener) || FOOTNOTE_START.test(opener)) continue
    const content = opensItem(opener, itemColumn[start] ?? 0) ? listItemContent(opener) : undefined
    if (indentOf(under) < Math.max(column, content ?? 0)) continue
    // The lines a `%%` comment covers are not part of the title.
    const title = lines
      .slice(start, i + 1)
      .map((text, at) => (at === 0 && content !== undefined ? text.slice(content) : text).trim())
      .filter((_, at) => start + at >= textStart && !commented[start + at])
      .join(' ')
    const depth = under.trim().startsWith('=') ? 1 : 2
    if (!commented[i]) found.push({ index: i, first: start, depth, title, setext: true })
    // The underline is part of this heading, not a line to read again.
    i++
    first = i + 1
  }
  return found
}

/** One heading of a markdown source, as {@link sourceHeadings} reports it. */
export interface SourceHeading {
  /** Heading text as written, markup and all — what an embed target names. */
  heading: string
  /** 1–6. */
  depth: number
  /** 1-based line number; for a setext heading, the first line of its title. */
  line: number
}

/**
 * Every heading in a markdown body, ATX and setext alike, with fences,
 * indented code, raw HTML blocks and `%%` comments skipped. The source must be
 * a body: a leading `---` is a thematic break, not frontmatter.
 *
 * The shape an editor host's `searchHeadings` answers with. A host completing
 * `[[Note#` has the target's SOURCE and nothing parsed, and the rule for which
 * `#` lines are headings — not the ones inside a fenced `bash` block or a
 * `%%` comment — is the same rule
 * {@link sliceByHeading} applies when the completed link is later embedded.
 * One implementation keeps the offer and the slice from disagreeing.
 */
export function sourceHeadings(markdown: string): SourceHeading[] {
  const lines = splitLines(markdown)
  return headings(lines, fencedLines(lines)).map((found) => ({
    heading: found.title,
    depth: found.depth,
    line: found.first + 1,
  }))
}

/**
 * Strip a heading down to the words a reader sees, so `![[Note#See the key]]`
 * finds `## See the **key**`. `loose` also turns punctuation into a space, as
 * Obsidian's own heading match has it: Obsidian writes `## Step 1: Install` as
 * `[[Note#Step 1 Install]]`, and a `|`, `[`, `]` or `#` cannot appear in a
 * link's heading text at all. Both sides of a comparison go through this, so
 * it only has to be consistent, not faithful.
 */
function normalizeHeading(value: string, loose: boolean): string {
  const words = value
    // `\*` is a literal asterisk, not emphasis; drop the backslash before the
    // markup strip below can mistake what follows it for markup.
    .replace(/\\([\p{P}\p{S}])/gu, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) =>
      (alias ?? target).trim(),
    )
    // `[alias](Note.md)` shows its alias, the same as a wikilink's.
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // A heading may also carry a block id; that is an anchor, not its text.
    .replace(BLOCK_ID_RE, '')
    .replace(/[*_`~]/g, '')
  return (loose ? words.replace(/[!"#$%&()+,./:;<=>?@^{|}\\[\]]/g, ' ') : words)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * The first heading in `found[from, to)` deeper than `depth` that matches
 * `text` — Obsidian matches on text, not on slug, ignoring case. A match with
 * the punctuation kept wins over one with it ignored, so a link to `C` reaches
 * `## C` rather than an earlier `## C++`.
 */
function matchHeading(
  found: Heading[],
  text: string,
  from = 0,
  to = found.length,
  depth = 0,
): number {
  for (const loose of [false, true]) {
    const want = normalizeHeading(text, loose)
    const at = found.findIndex(
      (candidate, k) =>
        k >= from &&
        k < to &&
        candidate.depth > depth &&
        normalizeHeading(candidate.title, loose) === want,
    )
    if (at >= 0) return at
  }
  return -1
}

/** The index in `found` of the first heading after `at`'s section. */
function sectionEnd(found: Heading[], at: number): number {
  const depth = (found[at] as Heading).depth
  const next = found.findIndex((candidate, k) => k > at && candidate.depth <= depth)
  return next < 0 ? found.length : next
}

/**
 * Where `heading` is in `found`, or -1. A `#` between two parts separates a
 * path, as in Obsidian's `[[Note#Heading#Sub]]`: each part is found in turn, a
 * heading deeper than the one before it, inside that one's section. When no
 * path matches, or the `#` leaves only one part (`C#`), the whole fragment is
 * tried as one heading's text — exactly first, so `C#` reaches `## C#` and not
 * an earlier `## C`.
 */
function findHeading(found: Heading[], heading: string): number {
  const parts = heading.split('#').filter((piece) => piece.trim())
  if (parts.length > 1) {
    let at = -1
    let from = 0
    let to = found.length
    let depth = 0
    for (const part of parts) {
      at = matchHeading(found, part, from, to, depth)
      if (at < 0) break
      depth = (found[at] as Heading).depth
      from = at + 1
      to = sectionEnd(found, at)
    }
    if (at >= 0) return at
  }
  return matchHeading(found, heading)
}

/**
 * The section a heading owns: the heading line through everything before the
 * next heading of the same or shallower depth. `heading` may be a
 * `Heading#Subheading` path. Returns `null` when no heading matches. The
 * slice keeps the source's line endings.
 */
export function sliceByHeading(markdown: string, heading: string): string | null {
  const lines = splitLines(markdown)
  const found = headings(lines, fencedLines(lines))
  const at = findHeading(found, heading)
  if (at < 0) return null

  const start = found[at] as Heading
  const next = found[sectionEnd(found, at)]
  const end = next ? next.first : lines.length
  return lines.slice(start.first, end).join(lineEnding(markdown)).trimEnd()
}

/**
 * The block a `^block-id` marks: the contiguous run of lines ending at the
 * marker, back to the preceding blank line or block boundary. The marker
 * itself is stripped, so the embedded copy does not re-declare the id. Returns
 * `null` when no line carries the id where the renderer would assign it. Like
 * {@link sliceByHeading}, the slice keeps the source's line endings.
 *
 * A line scan, so it can still differ from the page on a rare shape: a marker
 * in indented code or a table inside a quote reads as text, one followed by a
 * `%%comment%%` on its line is not seen, an ordered item not numbered 1 right
 * after a marker line in the same quote reads as a new block, a marker on the
 * title line of a callout that has a body is taken for the callout's, and one
 * after a link definition or a footnote of several lines for that block's. A
 * lone tag right under a nested quote, or under an item inside a quote, hides
 * the marker above it when it is still in the outer block. A marker at the end
 * of an item takes the items above it in the list too.
 */
export function sliceByBlockId(markdown: string, blockId: string): string | null {
  const lines = splitLines(markdown)
  const starts = fenceStarts(lines)
  const fenced = starts.map((start) => start >= 0)
  const tableRow = tableLines(lines, fenced)
  const read = readBlocks(lines, fenced, tableRow)
  const { nonText, itemColumn: columns, quoteText, openText } = read
  const commented = commentedLines(lines, fenced, nonText).ends

  // A heading is a block of its own: it ends the block above it and is not
  // part of the one below. Each of its lines maps to its first line — a
  // setext heading is its title and its underline.
  const headingStart = new Map<number, number>()
  const atx = new Set<number>()
  const underlines = new Set<number>()
  for (const found of headings(lines, fenced)) {
    headingStart.set(found.index, found.first)
    if (found.setext) {
      headingStart.set(found.index + 1, found.first)
      underlines.add(found.index + 1)
    } else atx.add(found.index)
  }

  const inQuote = (i: number): boolean => QUOTE_MARKER.test(lines[i] ?? '')
  /** Line `i` past its `>` markers, trimmed. */
  const text = (i: number): string => unquoted(lines[i] ?? '').trim()
  /** Is the line above `i` a lazy line of a quote's paragraph: text with no `>`? */
  const underLazyQuoteLine = (i: number): boolean => !!quoteText[i - 1] && !inQuote(i - 1)
  const inItem = itemLines(lines, headingStart, read)
  /** The column the text of the innermost open list item starts at, by line, or 0. */
  const itemColumn = columns.map((column, i) => (inItem[i] ? column : 0))
  /** Is line `i` outside the innermost list item that line `at` above it is in? */
  const isOutside = (i: number, at: number): boolean =>
    !inItem[i] || (columns[i] ?? 0) < (columns[at] ?? 0)

  // The first marker for an id owns it, and a block holds one id, so which
  // markers count depends on the ones above them.
  /** The last line of each block that a marker at its own end names. */
  const owned = new Set<number>()
  /**
   * The lines outside a quote that are a marker paragraph, or an item or
   * heading holding only a marker, each with the last line of the block it
   * names, or -1.
   */
  const alone = new Map<number, number>()
  /** The answers of `endsText` so far, by line. */
  const textAbove = new Map<number, boolean>()
  /** The lines that are a marker paragraph inside a quote. */
  const quotedAlone = new Set<number>()

  /**
   * Does the block ending at line `at` refuse a standalone marker below it,
   * because it has an id already or is a marker paragraph itself? A marker
   * inside an item names the item or a block in it, so the list still takes one
   * from outside.
   */
  const refusesMarker = (at: number, i: number): boolean => {
    if (inItem[at] && (owned.has(at) || isOutside(i, at))) return false
    return owned.has(at) || (alone.has(at) && !ATX_START.test(lines[at] ?? ''))
  }

  /**
   * Is the block ending at line `at`, above a standalone marker on line `i`, raw
   * HTML or a footnote definition? Neither renders an element to hold the id.
   * Inside an item, the block above a marker outside it is the list, which does;
   * a marker indented into a footnote names the note's paragraph.
   */
  const holdsNoId = (at: number, i: number): boolean => {
    const above = lines[at] ?? ''
    if (nonText[at] === 'lazy html' && isOutside(i, at)) return false
    // Indented to an item's text, it is that item's.
    const column = itemColumn[at] ?? 0
    if (column && !inItem[i] && indentOf(above) >= column) return false
    if (FOOTNOTE_START.test(above)) return !INDENTED_CODE.test(lines[i] ?? '')
    return !!nonText[at] && !INDENTED_CODE.test(above)
  }

  /**
   * Is there paragraph text for a marker line at `i + 1` to end, past any run of
   * marker lines? Not when the run is all there is, or when only a callout's
   * title is above it.
   */
  const endsText = (i: number): boolean => {
    let at = i
    // Lines a walk passed share its answer, so a long run is walked once.
    const settle = (answer: boolean): boolean => {
      for (let k = at; k <= i; k++) textAbove.set(k, answer)
      return answer
    }
    for (; isBareMarker(lines[at] ?? ''); at--) {
      const known = textAbove.get(at)
      if (known !== undefined) return settle(known)
      // The line that opens an item or a quote starts the paragraph.
      if (LIST_ITEM_START.test(text(at))) return settle(false)
      if (inQuote(at) && !inQuote(at - 1) && !underLazyQuoteLine(at)) return settle(false)
      if (inQuote(at) && inQuote(at - 1) && !text(at - 1)) return settle(false)
    }
    if (at < 0 || !text(at) || TASK_BOX.test(text(at))) return settle(false)
    return settle(!(inQuote(at) && !inQuote(at - 1) && CALLOUT_START.test(text(at))))
  }

  /**
   * Does line `i`, which holds a marker and no text (`> ^id`, `- ^id`), still
   * name a block? Only in a quote, when the quote has text above the marker.
   */
  const marksQuote = (i: number): boolean => {
    if (!inQuote(i)) alone.set(i, -1)
    if (!inQuote(i) || !STANDALONE_BLOCK_ID_RE.test(text(i))) return false
    let above = i - 1
    const opener = inQuote(above) ? text(above) : ''
    if (ATX_START.test(opener) || THEMATIC_BREAK.test(opener) || opensFence(opener)) {
      // Under a block with no paragraph to continue, it names that block.
      quotedAlone.add(i)
      return true
    }
    const isUnderline = quoteText[above - 1] && SETEXT_UNDERLINE.test(opener)
    if (EMPTY_ITEM.test(opener) && !quoteText[above] && !isUnderline) {
      // In the empty item, it is all the item holds. Outside, it names the list.
      const column = openItems().read(unquoted(lines[above] ?? ''), true)
      if (indentOf(unquoted(lines[i] ?? '')) >= column) return false
      quotedAlone.add(i)
      return true
    }
    if (underLazyQuoteLine(i) || opener) return endsText(above)
    quotedAlone.add(i)
    while (inQuote(above) && !text(above)) above--
    return inQuote(above) && !quotedAlone.has(above) && endsText(above)
  }

  /**
   * The final line of the block the marker ending line `i` names: only where
   * `remarkBlockIds` would take it, at the end of a heading or another block, or
   * as a marker paragraph of its own, which names the block above. -1 when it
   * names none.
   */
  const markedBlockEnd = (i: number): number => {
    const line = lines[i] ?? ''
    // A setext title that is only the marker keeps it as text; one whose last
    // line is the marker is named by it.
    const heading = headingStart.get(i)
    if (heading !== undefined && STANDALONE_BLOCK_ID_RE.test(line)) {
      const title = lines.slice(heading, i)
      return title.some((above) => !isBareMarker(above)) ? i : -1
    }
    // Past a lazy line, a quote line goes on with the same paragraph.
    const lazy = !inQuote(i) && inQuote(i + 1) && underLazyQuoteLine(i + 1)
    const next = lazy ? lines[i + 1]?.replace(QUOTE_MARKER, '') : lines[i + 1]
    // A table at the margin under a quote or an item is more of its lazy text.
    const isLazy = inQuote(i) || (inItem[i] && !/^[ \t]/.test(lines[i + 1] ?? ''))
    const nextIsBlock =
      fenced[i + 1] || nonText[i + 1] || (tableRow[i + 1] && !tableRow[i] && !isLazy)
    // More of a quote's paragraph, or a list marker that opens no item here, such
    // as `2.`, is more of the text.
    const below = lines[i + 1] ?? ''
    const isMarker = LIST_ITEM_START.test(below.trimStart()) && !THEMATIC_BREAK.test(below)
    const nextIsText =
      !inQuote(i) &&
      (underLazyQuoteLine(i + 2) ||
        (isMarker && headingStart.get(i + 1) !== i + 1 && !opensItem(below, columns[i + 1] ?? 0)))
    const ends = nextIsBlock || (!nextIsText && endsBlock(line, next, inItem[i] ?? false))
    if (!STANDALONE_BLOCK_ID_RE.test(line)) {
      // An indented line after a blank one is a footnote's or an item's, or it
      // would be code.
      const inContainer = inQuote(i) || inItem[i] || !lines[i - 1]?.trim()
      // A table row's trailing text is a cell, never the table's own text.
      const isHeading =
        heading !== undefined ||
        (inContainer && ATX_START.test(text(i).replace(LIST_ITEM_START, '')))
      if (tableRow[i] || !(isHeading || ends)) return -1
      return isBareMarker(line) && !marksQuote(i) ? -1 : i
    }
    if (!ends) return -1
    // Under a bullet with no text, the marker is all the item holds, as in `- ^x`.
    const bullet = lines[i - 1] ?? ''
    const column = columns[i - 1] ?? 0
    if (isEmptyItem(bullet, column) && indentOf(line) >= column) {
      alone.set(i, -1)
      return -1
    }
    if (openText[i - 1] || tableRow[i]) {
      // A lazy continuation of the paragraph, item or quote above: the marker
      // ends that block's last text run, so the block owns it. A run of
      // marker lines owns nothing unless text opens it. Raw HTML, code and
      // table rows own nothing, and a run under a heading, fence or rule is
      // a marker-only paragraph of its own.
      let above = i - 1
      while (above >= 0 && STANDALONE_BLOCK_ID_RE.test(lines[above] ?? '')) above--
      if (above < 0 || tableRow[i]) return -1
      if (!openText[above]) return -1
      return endsText(above) ? i : -1
    }
    let above = i - 1
    while (above >= 0 && !lines[above]?.trim()) above--
    // With no block above it, or one that has an id already, the marker owns
    // nothing, so it stays literal text — and a later marker with the same id
    // may still be the real one.
    let end = above < 0 || holdsNoId(above, i) || refusesMarker(above, i) ? -1 : above
    // Under an item's own marker paragraph, the item ends where that one's block does.
    const item = alone.get(above) ?? -1
    if (end >= 0 && item >= 0) end = item
    alone.set(i, end)
    return end
  }

  let last = -1
  let marker = -1
  const seen = new Set<string>()
  for (const [i, line] of lines.entries()) {
    if (fenced[i] || commented[i] || nonText[i]) continue
    const id = BLOCK_ID_RE.exec(line)?.[1]
    if (id === undefined) continue
    const end = markedBlockEnd(i)
    if (end < 0 || seen.has(id)) continue
    if (id === blockId) {
      last = end
      marker = i
      break
    }
    seen.add(id)
    if (end === i && !quotedAlone.has(i)) {
      owned.add(underlines.has(i + 1) && !underlines.has(i) ? i + 1 : i)
    }
  }
  if (last < 0) return null
  // The id sits on a setext heading's title line; its underline is part of the block.
  const idLine = last
  if (underlines.has(last + 1) && !underlines.has(last)) last++

  const line = (i: number) => lines[i] ?? ''
  /** Does the marker name the list that ends at `last`, and not an item in it? */
  const namesList = marker > last && isOutside(marker, last)
  /** The marker of the item line `i` opens, an ordered one's number left out. */
  const itemMarker = (i: number) =>
    opensItem(line(i), columns[i] ?? 0) ? /[-+*.)]/.exec(line(i))?.[0] : undefined
  /** The line that opens the item line `i` is in. */
  const itemStart = (i: number): number => {
    let at = i
    while (at > 0 && columns[at] && !itemMarker(at)) at--
    return at
  }
  const ownItem = itemStart(last)
  /**
   * Is line `i` in the item or list the marker names? A heading, a rule or code
   * there does not end it.
   */
  const isInside = (i: number) => {
    const column = columns[i] ?? 0
    return (
      column > 0 && indentOf(line(i)) >= column && (namesList || (marker <= last && i > ownItem))
    )
  }

  let start = last
  const heading = namesList && isInside(last) ? undefined : headingStart.get(last)
  if (heading !== undefined) {
    // The marker is on a heading, or stands below one: the heading is the block.
    start = heading
  } else if (fenced[last]) {
    // The block above the marker is itself a fenced code block — jump to its
    // opening delimiter instead of the generic blank-line scan below, which
    // would stop right on the closing fence and slice out just that one line.
    start = starts[last] ?? last
  } else {
    // Stop where the parser starts a new block without a blank line: after a
    // fence, a heading, a thematic break or an empty list item, and at a heading
    // line, a thematic break or the first line of a block quote. A quote's lazy
    // continuation lines stay with it. A `=` or `--` line that underlines
    // nothing is paragraph text.
    const isHeading = (i: number) => atx.has(i) && !isInside(i)
    const isRule = (i: number) => THEMATIC_BREAK.test(line(i)) && !underlines.has(i) && !isInside(i)
    const emptyItem = (i: number) =>
      isEmptyItem(line(i), columns[i] ?? 0) && !(namesList && columns[i + 1])
    const closesAbove = (i: number) =>
      fenced[i] || isHeading(i) || isRule(i) || (underlines.has(i) && !isInside(i)) || emptyItem(i)
    const leavesQuote = (i: number) =>
      (inQuote(i - 1) || quoteText[i - 1]) &&
      !inQuote(i) &&
      !quoteText[i] &&
      nonText[i] !== 'lazy html'
    /** Does line `i` open a list: its first item, or the first with another marker? */
    const startsList = (i: number) => {
      const own = itemMarker(i)
      // A list that starts inside a `%%` comment is sliced with the comment.
      if (!own || commented[i - 1]) return false
      // `- - a` opens two lists, and a marker in the outer one names the inner.
      if (i === last && marker > last && (columns[marker] ?? 0) > indentOf(line(i))) return true
      const above = itemStart(i - 1)
      if (!columns[above] || (itemMarker(above) ?? own) !== own) return true
      const inOuter = marker > last && (columns[marker] ?? 0) > indentOf(line(above))
      return inOuter && indentOf(line(i)) >= (columns[marker] ?? 0)
    }
    const opensBlock = (i: number) =>
      isHeading(i) ||
      isRule(i) ||
      (inQuote(i) && !inQuote(i - 1) && !underLazyQuoteLine(i)) ||
      leavesQuote(i) ||
      (!columns[i] && !!columns[i - 1]) ||
      // Code opens and ends a block with no blank line, but in a list it is part of the list.
      ((nonText[i] === 'code') !== (nonText[i - 1] === 'code') && !isInside(i)) ||
      startsList(i)
    while (start > 0 && line(start - 1).trim() && !closesAbove(start - 1) && !opensBlock(start)) {
      start--
    }
  }

  const block = lines.slice(start, last + 1)
  const at = idLine - start
  // Any other marker on that line is a repeat. It goes too, so that the copy does
  // not declare it, but not when it is all the line holds.
  if (idLine === marker || !isBareMarker(block[at] ?? '')) {
    block[at] = (block[at] ?? '').replace(BLOCK_ID_RE, '').trimEnd()
  }
  // Emptied, a marker line above a setext underline would split the title from it.
  if (!block[at] && at < block.length - 1) block.splice(at, 1)
  return block.join(lineEnding(markdown)).trimEnd()
}

/** Apply whichever fragment an embed carried; no fragment returns the note as given. */
export function sliceEmbed(
  markdown: string,
  fragment: { heading?: string; blockId?: string },
): string | null {
  if (fragment.blockId) return sliceByBlockId(markdown, fragment.blockId)
  if (fragment.heading) return sliceByHeading(markdown, fragment.heading)
  return markdown
}
