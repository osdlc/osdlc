/**
 * Byte splices for table structure: new row lines, and per-line cell inserts
 * and deletes. Each splice touches only its own bytes. Nothing else on the
 * line moves. A row is passed as its own text (`line`, starting at
 * `span.from`) beside its {@link TableRowSpan}.
 */

import { endsWithEscape } from './cell-text.ts'
import type { TableCellSpan, TableRowSpan } from './row.ts'

/** A fresh row line `| a | b |` and each cell's content-start offset. */
export function rowLineText(cells: readonly string[]): { text: string; offsets: number[] } {
  let text = '|'
  const offsets: number[] = []
  for (const cell of cells) {
    text += ' '
    offsets.push(text.length)
    text += `${cell} |`
  }
  return { text, offsets }
}

/**
 * One line's splice, plus where the cursor lands if this is the cursor's line.
 *
 * @experimental
 */
export interface LineSplice {
  change: { from: number; to?: number; insert?: string } | null
  /** Old-text position the cursor is anchored to, and its offset past the splice. */
  anchor: number
  offset: number
}

/**
 * Every table line in document order with the text a new cell takes there.
 *
 * @experimental
 */
export function tableLines(table: {
  rows: readonly TableRowSpan[]
  delimiter: TableRowSpan | null
}): { span: TableRowSpan; filler: string }[] {
  const lines: { span: TableRowSpan; filler: string }[] = []
  if (table.rows[0]) lines.push({ span: table.rows[0], filler: '' })
  if (table.delimiter) lines.push({ span: table.delimiter, filler: '---' })
  for (const row of table.rows.slice(1)) lines.push({ span: row, filler: '' })
  return lines
}

/**
 * Whether a pipe closes the row after its last cell (a lone `|` counts).
 *
 * @experimental
 */
export function hasTrailingPipe(span: TableRowSpan): boolean {
  const last = span.cells[span.cells.length - 1]
  const lastPipe = span.pipes[span.pipes.length - 1]
  return lastPipe !== undefined && (last === undefined || lastPipe === last.to)
}

function cellSource(line: string, span: TableRowSpan, cell: TableCellSpan): string {
  return line.slice(cell.from - span.from, cell.to - span.from)
}

/** Whether a pipe before the row's first cell opened it, indented 0-3 spaces or not. */
function hasOpeningPipe(span: TableRowSpan): boolean {
  return span.pipes[0] !== undefined && span.pipes[0] < (span.cells[0]?.from ?? 0)
}

/**
 * Bytes of a new cell next to `neighbour`: `filler` with one space per side
 * when the neighbouring cell is padded, bare when the row is compact (`|x|y|`).
 * A filler that ends in an escape is always padded, so it cannot escape the
 * pipe after it.
 */
function newCellText(
  line: string,
  span: TableRowSpan,
  neighbour: TableCellSpan | undefined,
  filler: string,
): string {
  const text = neighbour ? cellSource(line, span, neighbour) : ' '
  const padded = text.startsWith(' ') || text.endsWith(' ') || endsWithEscape(filler)
  return padded ? ` ${filler} ` : filler
}

/**
 * Splice an empty cell in so it becomes column `at` of this line.
 *
 * @experimental
 */
export function insertCellSplice(
  line: string,
  span: TableRowSpan,
  at: number,
  filler: string,
): LineSplice {
  const { cells } = span
  const cell = cells[at]
  if (cell) {
    const text = newCellText(line, span, cell, filler)
    if (at > 0 || hasOpeningPipe(span)) {
      // The new cell goes right after the pipe that opened `cell`.
      return {
        change: { from: cell.from, insert: `${text}|` },
        anchor: cell.from,
        offset: Math.min(1, text.length),
      }
    }
    // No opening pipe: an empty first cell needs one, so the splice supplies it.
    return {
      change: { from: span.from, insert: `|${text}|` },
      anchor: span.from,
      offset: 1 + Math.min(1, text.length),
    }
  }
  // Past the last cell: append one cell after the closing pipe. A row without
  // one cannot carry an empty trailing cell, so it stays as it is.
  if (!hasTrailingPipe(span)) return { change: null, anchor: span.to, offset: 0 }
  const end = span.pipes[span.pipes.length - 1]! + 1
  const text = newCellText(line, span, cells[cells.length - 1], filler)
  return {
    change: { from: end, insert: `${text}|` },
    anchor: end,
    offset: Math.min(1, text.length),
  }
}

/**
 * An insert that pads a short row, and each new cell's content offset in it.
 *
 * @experimental
 */
export interface RowPad {
  from: number
  insert: string
  contents: number[]
}

/**
 * Pad a short row to `width` cells, appended after its last cell in the
 * row's own padding style. A row without a closing pipe gets one first: an
 * empty last cell needs a pipe after it. A space goes before that pipe when the
 * new cells are padded and the row does not end in a space already, or when the
 * last cell ends in a backslash that would escape the pipe. Null when the row
 * is wide enough, or when the line has no pipe and no cell, such as an empty
 * line: it is not a row.
 *
 * @experimental
 */
export function padRowSplice(
  line: string,
  span: TableRowSpan,
  width: number,
  filler = '',
): RowPad | null {
  const missing = width - span.cells.length
  if (missing <= 0) return null
  const append = insertCellSplice(line, span, span.cells.length, filler)
  let from: number
  let cell: string
  let insert = ''
  if (append.change) {
    from = append.change.from
    cell = append.change.insert ?? '|'
  } else {
    const last = span.cells[span.cells.length - 1]
    if (!last) return null
    const text = newCellText(line, span, last, filler)
    from = last.to
    const source = cellSource(line, span, last)
    const bare = text === filler ? !endsWithEscape(source) : source.endsWith(' ')
    insert = bare ? '|' : ' |'
    cell = `${text}|`
  }
  const contents: number[] = []
  for (let i = 0; i < missing; i++) {
    contents.push(insert.length + (cell.startsWith(' ') ? 1 : 0))
    insert += cell
  }
  return { from, insert, contents }
}

/** Whether a cell holds only spaces, or nothing. */
function isEmptyCell(cell: TableCellSpan): boolean {
  return cell.content.from === cell.content.to
}

/**
 * Splice column `col` out of this line: its bytes plus one adjacent pipe. The
 * pipe stays where the line needs it to stay a row with its other cells: when
 * it is the row's opening pipe; after the first cell of a row with no opening
 * pipe, where it becomes the opening pipe; and at the end of an unclosed row,
 * when the cell before holds only spaces or the row has no other pipe. A row
 * that is one cell and no pipe becomes a lone pipe.
 *
 * @experimental
 */
export function deleteCellSplice(span: TableRowSpan, col: number): LineSplice {
  const { cells } = span
  const cell = cells[col]
  if (!cell) {
    // Ragged row with no such cell: untouched, cursor to its last cell.
    return { change: null, anchor: cells[cells.length - 1]?.content.from ?? span.from, offset: 0 }
  }
  const next = cells[col + 1]
  const prev = cells[col - 1]
  if (!next && !prev && span.pipes.length === 0) {
    // A blank line would end the table.
    return { change: { from: cell.from, to: cell.to, insert: '|' }, anchor: span.from, offset: 0 }
  }
  const change = { from: cell.from, to: cell.to }
  if (next || hasTrailingPipe(span)) {
    // Remove the pipe after the cell. With no opening pipe, the first cell's
    // pipe opens the row instead: the next cell would start the line, where an
    // empty one is no cell, 4 spaces are a code block and `-` is a list item.
    if (prev || hasOpeningPipe(span)) change.to++
  } else if (prev && !isEmptyCell(prev) && span.pipes.length > 1) {
    // An unclosed last cell: remove the pipe before it instead. An empty cell
    // before it needs that pipe to close it, a line with no pipe can read as
    // something else (`---`), and a row's opening pipe stays.
    change.from--
  }
  return { change, anchor: (next ?? prev)?.content.from ?? span.from, offset: 0 }
}
