/**
 * CommonMark's block phase, line by line. The parser follows the spec's
 * "Appendix: A parsing strategy" in the shape of the reference parsers (cmark
 * and commonmark.js): for each line, match the open containers, open new
 * blocks, then add the rest to a leaf or take it as a lazy continuation line.
 * It never parses inlines, except the link reference definitions at the start
 * of a paragraph, which decide whether its lines are text.
 *
 * Each line's record names the block it went to. A paragraph's lines change
 * kind when it closes (link reference definitions), when a setext underline
 * follows (heading text) or when a delimiter row follows (a table header).
 */

import {
  atxHeading,
  closingFence,
  delimiterRowCells,
  htmlBlockEnds,
  htmlBlockStart,
  isSpaceOrTab,
  linkReferenceDefinitionEnd,
  listMarker,
  type ListMarker,
  openingFence,
  rowCells,
  setextUnderline,
  thematicBreak,
} from './scan.ts'
import type { ClassifyOptions, Container, LineInfo, LineKind } from './types.ts'
import { splitLines } from './split.ts'

const CODE_INDENT = 4

type BlockType =
  | 'document'
  | 'block_quote'
  | 'list'
  | 'item'
  | 'paragraph'
  | 'heading'
  | 'thematic_break'
  | 'code_block'
  | 'html_block'
  | 'table'

interface ListData extends ListMarker {
  /** Columns from where the item's parent content starts to the marker. */
  markerOffset: number
  /** Columns from the marker to the item's content. */
  padding: number
}

interface Block {
  type: BlockType
  parent: Block | null
  children: number
  open: boolean
  /** The container this block is, for a block quote or a list item. */
  container: Container | null
  /** The containers around this block and the block itself, once asked for. */
  containers: readonly Container[] | null
  list: ListData | null
  fenced: boolean
  fenceChar: number
  fenceLength: number
  fenceOffset: number
  htmlType: number
  /** A paragraph's or code block's lines, by index. */
  lines: number[]
  /** A paragraph's line texts, past their leading spaces and tabs. */
  texts: string[]
  /**
   * For each of a paragraph's lines, whether it is a lazy line with spaces or
   * tabs before its text. cmark-gfm keeps those in the paragraph, so a table
   * header there that starts with `|` has an empty cell before the pipe.
   */
  lazyIndent: boolean[]
  /** How many of a paragraph's lines are link reference definitions so far. */
  consumed: number
  /**
   * Whether a delimiter row followed this paragraph and did not match its
   * last line. cmark-gfm then never reads the paragraph as a table header.
   */
  tableTried: boolean
}

interface Record {
  kind: LineKind
  block: Block
  contentStart: number
  lazy: boolean
  blank: boolean
}

function newBlock(type: BlockType, parent: Block | null): Block {
  return {
    type,
    parent,
    children: 0,
    open: true,
    container: null,
    containers: null,
    list: null,
    fenced: false,
    fenceChar: 0,
    fenceLength: 0,
    fenceOffset: 0,
    htmlType: 0,
    lines: [],
    texts: [],
    lazyIndent: [],
    consumed: 0,
    tableTried: false,
  }
}

function acceptsLines(type: BlockType): boolean {
  return type === 'paragraph' || type === 'code_block' || type === 'html_block' || type === 'table'
}

function canContain(parent: BlockType, child: BlockType): boolean {
  switch (parent) {
    case 'document':
    case 'block_quote':
    case 'item':
      return child !== 'item'
    case 'list':
      return child === 'item'
    default:
      return false
  }
}

/** Whether a line's text at `at` could start a block other than a paragraph. */
function maybeSpecial(code: number): boolean {
  // # ` ~ * + _ = < > - | : and digits
  return (
    code === 35 ||
    code === 96 ||
    code === 126 ||
    code === 42 ||
    code === 43 ||
    code === 95 ||
    code === 61 ||
    code === 60 ||
    code === 62 ||
    code === 45 ||
    code === 124 ||
    code === 58 ||
    (code >= 48 && code <= 57)
  )
}

class BlockParser {
  private readonly doc = newBlock('document', null)
  private tip: Block = this.doc
  private oldtip: Block = this.doc
  private lastMatchedContainer: Block = this.doc
  private allClosed = true
  private readonly records: Record[] = []
  private readonly tables: boolean

  // The line being read, and where in it.
  private line = ''
  private lineIndex = 0
  private offset = 0
  private column = 0
  private nextNonspace = 0
  private nextNonspaceColumn = 0
  private indent = 0
  private indented = false
  private blank = false
  /**
   * Where the last thematic break scan on this line stopped, or -1. A start
   * before it is not a break either: a line of nested items such as
   * `- - - x` would otherwise be scanned again at every marker.
   */
  private breakScanEnd = -1
  /** The open blocks, from the document to the tip. */
  private readonly openBlocks: Block[] = [this.doc]
  /** Where the open block quotes are in `openBlocks`, outermost first. */
  private readonly openQuotes: number[] = []
  /** Where the last scan for the next nonspace started on this line, or -1. */
  private scanFrom = -1
  private contentStart = 0
  /** The kind a block start gave the line, for a line it took whole. */
  private startKind: LineKind | null = null

  constructor(tables: boolean) {
    this.tables = tables
  }

  parse(texts: readonly string[], from: number): Record[] {
    for (let i = from; i < texts.length; i++) this.incorporateLine(texts[i]!, i)
    while (this.tip !== this.doc) this.finalize(this.tip)
    this.finalize(this.doc)
    return this.records
  }

  private findNextNonspace(): void {
    const s = this.line
    // Between the last scan's start and what it found there are only spaces
    // and tabs, so the same text follows any offset in between. Scanning
    // again would make a line of deeply nested items quadratic.
    if (this.scanFrom !== -1 && this.scanFrom <= this.offset && this.offset <= this.nextNonspace) {
      this.indent = this.nextNonspaceColumn - this.column
      this.indented = this.indent >= CODE_INDENT
      return
    }
    this.scanFrom = this.offset
    let i = this.offset
    let cols = this.column
    while (i < s.length) {
      const code = s.charCodeAt(i)
      if (code === 32) {
        i++
        cols++
      } else if (code === 9) {
        i++
        cols += 4 - (cols % 4)
      } else {
        break
      }
    }
    this.blank = i >= s.length
    this.nextNonspace = i
    this.nextNonspaceColumn = cols
    this.indent = cols - this.column
    this.indented = this.indent >= CODE_INDENT
  }

  private advanceNextNonspace(): void {
    this.offset = this.nextNonspace
    this.column = this.nextNonspaceColumn
  }

  /** Step `count` characters, or with `columns` `count` columns, a tab taking part of itself. */
  private advanceOffset(count: number, columns: boolean): void {
    const s = this.line
    let left = count
    while (left > 0 && this.offset < s.length) {
      if (s.charCodeAt(this.offset) === 9) {
        const toTab = 4 - (this.column % 4)
        if (columns) {
          // A tab wider than what is left is taken in part, and the offset stays on it.
          const partial = toTab > left
          const step = partial ? left : toTab
          this.column += step
          if (!partial) this.offset++
          left -= step
        } else {
          this.column += toTab
          this.offset++
          left--
        }
      } else {
        this.offset++
        this.column++
        left--
      }
    }
  }

  private addChild(type: BlockType): Block {
    while (!canContain(this.tip.type, type)) this.finalize(this.tip)
    const block = newBlock(type, this.tip)
    this.tip.children++
    this.tip = block
    if (type === 'block_quote') this.openQuotes.push(this.openBlocks.length)
    this.openBlocks.push(block)
    return block
  }

  private closeUnmatchedBlocks(): void {
    if (this.allClosed) return
    while (this.oldtip !== this.lastMatchedContainer) {
      const parent = this.oldtip.parent!
      this.finalize(this.oldtip)
      this.oldtip = parent
    }
    this.allClosed = true
  }

  private finalize(block: Block): void {
    this.close(block)
    if (block.type === 'paragraph') {
      // A paragraph of definitions only still counts as its item's child, as
      // in commonmark.js, which drops it only once the document is read: a
      // second blank line after `- [a]: /u` does not end the item.
      this.resolveDefinitions(block)
    } else if (block.type === 'code_block' && !block.fenced) {
      // Blank lines after indented code are not part of it.
      for (let i = block.lines.length - 1; i >= 0; i--) {
        const record = this.records[block.lines[i]!]!
        if (!record.blank) break
        record.kind = 'blank'
      }
    }
    if (block.parent !== null) this.tip = block.parent
  }

  /** Marks `block`, the tip, closed. */
  private close(block: Block): void {
    block.open = false
    if (this.openBlocks.at(-1) !== block) throw new Error('only the tip closes')
    this.openBlocks.pop()
    if (this.openQuotes.at(-1) === this.openBlocks.length) this.openQuotes.pop()
  }

  /** Takes the link reference definitions at the start of a paragraph's lines not yet taken. */
  private resolveDefinitions(block: Block): void {
    if (block.consumed === block.lines.length) return
    const text = `${block.texts.slice(block.consumed).join('\n')}\n`
    let pos = 0
    for (;;) {
      const end = linkReferenceDefinitionEnd(text, pos)
      if (end === -1) break
      pos = end
    }
    let lines = 0
    for (let i = 0; i < pos; i++) if (text.charCodeAt(i) === 10) lines++
    for (let i = 0; i < lines; i++) {
      this.records[block.lines[block.consumed + i]!]!.kind = 'link-reference-definition'
    }
    block.consumed += lines
  }

  private record(kind: LineKind, block: Block, lazy: boolean): void {
    this.records[this.lineIndex] = {
      kind,
      block,
      contentStart: this.contentStart,
      lazy,
      blank: this.blank,
    }
  }

  /** Adds the line, from the current offset, to a paragraph. */
  private addParagraphLine(block: Block, lazy: boolean): void {
    block.lines.push(this.lineIndex)
    block.texts.push(this.line.slice(this.offset))
    block.lazyIndent.push(lazy && this.offset > this.contentStart)
    this.record('paragraph', block, lazy)
  }

  // Continuation: 0 matched, 1 not matched, 2 the line is done (a closing fence).
  private continues(block: Block): 0 | 1 | 2 {
    const s = this.line
    switch (block.type) {
      case 'document':
      case 'list':
        return 0
      case 'block_quote':
        if (!this.indented && s.charCodeAt(this.nextNonspace) === 62) {
          this.advanceNextNonspace()
          this.advanceOffset(1, false)
          if (isSpaceOrTab(s.charCodeAt(this.offset))) this.advanceOffset(1, true)
          return 0
        }
        return 1
      case 'item': {
        const list = block.list!
        if (this.blank) {
          // A blank line after an empty item ends it.
          if (block.children === 0) return 1
          this.advanceNextNonspace()
        } else if (this.indent >= list.markerOffset + list.padding) {
          this.advanceOffset(list.markerOffset + list.padding, true)
        } else {
          return 1
        }
        return 0
      }
      case 'heading':
      case 'thematic_break':
        return 1
      case 'code_block':
        if (block.fenced) {
          if (
            this.indent <= 3 &&
            s.charCodeAt(this.nextNonspace) === block.fenceChar &&
            closingFence(s, this.nextNonspace, block.fenceChar) >= block.fenceLength
          ) {
            this.record('code-fence', block, false)
            this.finalize(block)
            return 2
          }
          // Skip the spaces the opening fence was indented by.
          let i = block.fenceOffset
          while (i > 0 && isSpaceOrTab(s.charCodeAt(this.offset))) {
            this.advanceOffset(1, true)
            i--
          }
          return 0
        }
        if (this.indent >= CODE_INDENT) this.advanceOffset(CODE_INDENT, true)
        else if (this.blank) this.advanceNextNonspace()
        else return 1
        return 0
      case 'html_block':
        return this.blank && (block.htmlType === 6 || block.htmlType === 7) ? 1 : 0
      case 'paragraph':
        return this.blank ? 1 : 0
      case 'table':
        // A row needs a cell: a blank line or a lone `|` ends the table.
        return this.blank || rowCells(s, this.nextNonspace) === 0 ? 1 : 0
    }
  }

  // Block starts: 0 none, 1 a container (keep looking), 2 a leaf.
  private blockQuoteStart(): 0 | 1 | 2 {
    if (this.indented || this.line.charCodeAt(this.nextNonspace) !== 62) return 0
    this.advanceNextNonspace()
    this.advanceOffset(1, false)
    if (isSpaceOrTab(this.line.charCodeAt(this.offset))) this.advanceOffset(1, true)
    const line = this.lineIndex
    this.closeUnmatchedBlocks()
    this.addChild('block_quote').container = { kind: 'block-quote', line }
    return 1
  }

  private atxHeadingStart(): 0 | 1 | 2 {
    if (this.indented || !atxHeading(this.line, this.nextNonspace)) return 0
    this.closeUnmatchedBlocks()
    this.addChild('heading')
    this.startKind = 'atx-heading'
    return 2
  }

  private fencedCodeStart(): 0 | 1 | 2 {
    if (this.indented) return 0
    const fence = openingFence(this.line, this.nextNonspace)
    if (fence === null) return 0
    this.closeUnmatchedBlocks()
    const block = this.addChild('code_block')
    block.fenced = true
    block.fenceChar = fence.char
    block.fenceLength = fence.length
    block.fenceOffset = this.indent
    this.startKind = 'code-fence'
    return 2
  }

  private htmlBlockStart(container: Block): 0 | 1 | 2 {
    if (this.indented) return 0
    const kind = htmlBlockStart(this.line, this.nextNonspace)
    if (kind === 0) return 0
    if (kind === 7) {
      // Kind 7 cannot interrupt a paragraph, a lazy one included.
      const lazy = !this.allClosed && !this.blank && this.tip.type === 'paragraph'
      if (container.type === 'paragraph' || lazy) return 0
    }
    this.closeUnmatchedBlocks()
    this.addChild('html_block').htmlType = kind
    return 2
  }

  private setextHeadingStart(container: Block): 0 | 1 | 2 {
    if (
      this.indented ||
      container.type !== 'paragraph' ||
      !setextUnderline(this.line, this.nextNonspace)
    ) {
      return 0
    }
    this.closeUnmatchedBlocks()
    this.resolveDefinitions(container)
    if (container.consumed === container.lines.length) return 0
    container.type = 'heading'
    for (let i = container.consumed; i < container.lines.length; i++) {
      this.records[container.lines[i]!]!.kind = 'setext-heading'
    }
    this.startKind = 'setext-underline'
    return 2
  }

  private thematicBreakStart(): 0 | 1 | 2 {
    if (this.indented || this.nextNonspace < this.breakScanEnd) return 0
    const end = thematicBreak(this.line, this.nextNonspace)
    if (end !== -1) {
      this.breakScanEnd = end
      return 0
    }
    this.closeUnmatchedBlocks()
    this.addChild('thematic_break')
    this.startKind = 'thematic-break'
    return 2
  }

  private listItemStart(container: Block): 0 | 1 | 2 {
    if (this.indent >= CODE_INDENT) return 0
    const s = this.line
    const marker = listMarker(s, this.nextNonspace)
    if (marker === null) return 0
    const interrupts = container.type === 'paragraph'
    // An ordered list interrupts a paragraph only when it starts at 1, and an
    // empty item cannot interrupt one.
    if (interrupts && marker.start !== null && marker.start !== 1) return 0
    if (interrupts) {
      let i = this.nextNonspace + marker.length
      while (i < s.length && isSpaceOrTab(s.charCodeAt(i))) i++
      if (i >= s.length) return 0
    }
    const markerOffset = this.indent
    const markerColumn = this.nextNonspaceColumn
    this.advanceNextNonspace()
    this.advanceOffset(marker.length, true)
    const spacesStartCol = this.column
    const spacesStartOffset = this.offset
    do {
      this.advanceOffset(1, true)
    } while (this.column - spacesStartCol < 5 && isSpaceOrTab(s.charCodeAt(this.offset)))
    const blankItem = this.offset >= s.length
    const spacesAfterMarker = this.column - spacesStartCol
    let padding: number
    if (spacesAfterMarker >= 5 || spacesAfterMarker < 1 || blankItem) {
      padding = marker.length + 1
      this.column = spacesStartCol
      this.offset = spacesStartOffset
      if (isSpaceOrTab(s.charCodeAt(this.offset))) this.advanceOffset(1, true)
    } else {
      padding = marker.length + spacesAfterMarker
    }
    const data: ListData = { ...marker, markerOffset, padding }
    const line = this.lineIndex
    this.closeUnmatchedBlocks()
    const list = this.tip
    if (
      list.type !== 'list' ||
      list.list!.marker !== data.marker ||
      (list.list!.start === null) !== (data.start === null)
    ) {
      this.addChild('list').list = data
    }
    const item = this.addChild('item')
    item.list = data
    item.container = {
      kind: 'list-item',
      line,
      marker: data.marker,
      start: data.start,
      contentColumn: markerColumn + padding,
    }
    return 1
  }

  private indentedCodeStart(): 0 | 1 | 2 {
    if (!this.indented || this.tip.type === 'paragraph' || this.blank) return 0
    this.advanceOffset(CODE_INDENT, true)
    this.closeUnmatchedBlocks()
    this.addChild('code_block')
    return 2
  }

  /** A GFM table: the paragraph's last line is its header, and this line its delimiter row. */
  private tableStart(container: Block): 0 | 1 | 2 {
    if (!this.tables || this.indented || container.type !== 'paragraph') return 0
    if (container.lines.length === container.consumed || container.tableTried) return 0
    const cells = delimiterRowCells(this.line, this.nextNonspace)
    if (cells === 0) return 0
    const header = container.texts.at(-1)!
    const indentCell = container.lazyIndent.at(-1)! && header.startsWith('|') ? 1 : 0
    if (rowCells(header, 0) + indentCell !== cells) {
      container.tableTried = true
      return 0
    }
    this.closeUnmatchedBlocks()
    const headerLine = container.lines.pop()!
    container.texts.pop()
    container.lazyIndent.pop()
    if (container.lines.length > container.consumed) {
      this.finalize(container)
    } else {
      this.close(container)
      container.parent!.children--
      this.tip = container.parent!
    }
    const table = this.addChild('table')
    const record = this.records[headerLine]!
    record.kind = 'table-header'
    record.block = table
    this.startKind = 'table-delimiter'
    return 2
  }

  private tryStarts(container: Block): 0 | 1 | 2 {
    let res = this.blockQuoteStart()
    if (res !== 0) return res
    res = this.atxHeadingStart()
    if (res !== 0) return res
    res = this.fencedCodeStart()
    if (res !== 0) return res
    res = this.htmlBlockStart(container)
    if (res !== 0) return res
    res = this.setextHeadingStart(container)
    if (res !== 0) return res
    res = this.thematicBreakStart()
    if (res !== 0) return res
    res = this.listItemStart(container)
    if (res !== 0) return res
    res = this.indentedCodeStart()
    if (res !== 0) return res
    return this.tableStart(container)
  }

  private incorporateLine(text: string, index: number): void {
    this.line = text
    this.lineIndex = index
    this.offset = 0
    this.column = 0
    this.blank = false
    this.scanFrom = -1
    this.breakScanEnd = -1
    this.contentStart = 0
    this.startKind = null
    this.oldtip = this.tip

    let container = this.doc
    const open = this.openBlocks
    for (let i = 1; i < open.length; i++) {
      container = open[i]!
      this.findNextNonspace()
      if (this.blank && container.type === 'item' && i < open.length - 1) {
        // A blank rest of the line continues every list item that has a
        // child, so it continues all of them up to the next block quote or
        // the tip, and takes them in one step rather than one at a time.
        this.advanceNextNonspace()
        this.contentStart = this.offset
        const quote = this.openQuotes.find((q) => q > i)
        i = (quote ?? open.length - 1) - 1
        container = open[i]!
        continue
      }
      const res = this.continues(container)
      if (res === 2) return
      if (res === 1) {
        container = container.parent!
        break
      }
      if (container.container !== null) this.contentStart = this.offset
    }
    this.allClosed = container === this.oldtip
    this.lastMatchedContainer = container

    let matchedLeaf =
      container.type !== 'paragraph' && container.type !== 'table' && acceptsLines(container.type)
    while (!matchedLeaf) {
      this.findNextNonspace()
      if (!this.indented && !maybeSpecial(this.line.charCodeAt(this.nextNonspace))) {
        this.advanceNextNonspace()
        break
      }
      const res = this.tryStarts(container)
      if (res === 0) {
        this.advanceNextNonspace()
        break
      }
      container = this.tip
      if (res === 2) {
        matchedLeaf = true
      } else {
        this.contentStart = this.offset
      }
    }

    if (!this.allClosed && !this.blank && this.tip.type === 'paragraph') {
      // A lazy continuation line.
      this.addParagraphLine(this.tip, true)
      return
    }
    this.closeUnmatchedBlocks()
    if (this.startKind !== null) {
      this.record(this.startKind, container, false)
      return
    }
    switch (container.type) {
      case 'paragraph':
        this.addParagraphLine(container, false)
        return
      case 'code_block':
        container.lines.push(index)
        this.record(container.fenced ? 'fenced-code' : 'indented-code', container, false)
        return
      case 'html_block':
        this.record('html', container, false)
        if (
          container.htmlType <= 5 &&
          htmlBlockEnds(this.line.slice(this.offset), container.htmlType)
        ) {
          this.finalize(container)
        }
        return
      case 'table':
        this.record('table-row', container, false)
        return
      default:
        if (this.offset < text.length && !this.blank) {
          this.advanceNextNonspace()
          this.addParagraphLine(this.addChild('paragraph'), false)
        } else {
          this.record('blank', container, false)
        }
    }
  }
}

/** The block quotes and list items around `block`, and `block` itself when it is one. */
function containersOf(block: Block): readonly Container[] {
  if (block.containers !== null) return block.containers
  const containers: Container[] = []
  for (let b: Block | null = block; b !== null; b = b.parent) {
    if (b.container !== null) containers.push(b.container)
  }
  block.containers = containers.length === 0 ? NO_CONTAINERS : containers.reverse()
  return block.containers
}

const NO_CONTAINERS: readonly Container[] = []

/** Where a frontmatter block ends: the index of its closing line, or -1. */
function frontmatterEnd(texts: readonly string[]): number {
  const fence = (text: string) => /^---[ \t]*$/.test(text)
  if (texts.length === 0 || !fence(texts[0]!)) return -1
  for (let i = 1; i < texts.length; i++) if (fence(texts[i]!)) return i
  return -1
}

/** `markdown-link`'s `'skill-export'` fences: one line at a time, with no containers. */
function classifyFlat(texts: readonly string[], from: number, infos: LineInfo[]): void {
  let open: { char: number; length: number } | null = null
  for (let i = from; i < texts.length; i++) {
    const text = texts[i]!
    let at = 0
    while (at < 3 && text.charCodeAt(at) === 32) at++
    const char = text.charCodeAt(at)
    let run = 0
    if (char === 96 || char === 126) while (text.charCodeAt(at + run) === char) run++
    let kind: LineKind
    if (open !== null) {
      if (run >= 3 && char === open.char && run >= open.length) {
        open = null
        kind = 'code-fence'
      } else {
        kind = 'fenced-code'
      }
    } else if (run >= 3) {
      open = { char, length: run }
      kind = 'code-fence'
    } else {
      kind = /^[ \t]*$/.test(text) ? 'blank' : 'paragraph'
    }
    infos.push({ kind, containers: NO_CONTAINERS, contentStart: 0, lazy: false })
  }
}

/**
 * What each line of `source` is: its block kind, the block quotes and list
 * items around it, and where its text starts past their markers.
 *
 * Lines end at `\n`, `\r\n` or `\r`, and a line ending at the end of the
 * source starts no further line, so `'a\n'` is one line and `''` none. A
 * leading byte order mark is not part of the first line.
 *
 * @example
 * ```ts
 * classifyLines('> # Title\n> text\nmore').map((l) => l.kind)
 * // ['atx-heading', 'paragraph', 'paragraph'] (the last one lazy)
 * ```
 */
export function classifyLines(source: string, options: ClassifyOptions = {}): LineInfo[] {
  const texts = splitLines(source).map((l) => source.slice(l.start, l.end))
  const infos: LineInfo[] = []
  let from = 0
  if (options.frontmatter ?? true) {
    const end = frontmatterEnd(texts)
    for (let i = 0; i <= end; i++) {
      infos.push({ kind: 'frontmatter', containers: NO_CONTAINERS, contentStart: 0, lazy: false })
    }
    from = end + 1
  }
  if (options.rules === 'skill-export') {
    classifyFlat(texts, from, infos)
    return infos
  }
  const records = new BlockParser(options.tables ?? true).parse(texts, from)
  for (let i = from; i < texts.length; i++) {
    const r = records[i]!
    infos.push({
      kind: r.kind,
      containers: containersOf(r.block),
      contentStart: r.contentStart,
      lazy: r.lazy,
    })
  }
  return infos
}
