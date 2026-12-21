/**
 * Table splices that need the document: row text read from the state, new
 * row lines under a container prefix. The string splices themselves live in
 * `@osdlc/gfm-table`.
 */

import type { EditorState } from '@codemirror/state'
import {
  insertCellSplice as insertCell,
  type LineSplice,
  padRowSplice as padRow,
  type RowPad,
  rowLineText,
  type TableRowSpan,
} from '@osdlc/gfm-table'
import { insertedLength } from '../commands.ts'
import type { TableModel } from './table-model.ts'

export {
  deleteCellSplice,
  hasTrailingPipe,
  type LineSplice,
  type RowPad,
  rowLineText,
  tableLines,
} from '@osdlc/gfm-table'

function rowText(state: EditorState, span: TableRowSpan): string {
  return state.sliceDoc(span.from, span.to)
}

/** Splice an empty cell in so it becomes column `at` of this line. */
export function insertCellSplice(
  state: EditorState,
  span: TableRowSpan,
  at: number,
  filler: string,
): LineSplice {
  return insertCell(rowText(state, span), span, at, filler)
}

/** Pad a short row to `width` cells; null when the row is wide enough. */
export function padRowSplice(
  state: EditorState,
  span: TableRowSpan,
  width: number,
  filler = '',
): RowPad | null {
  return padRow(rowText(state, span), span, width, filler)
}

/**
 * `count` blank rows, as wide as the table, below `rowIdx` (`'below'`) or
 * above it (`'above'`). Rows never land between header and delimiter:
 * relative to the header, both directions produce the first body row.
 * Each new line repeats the anchor line's container prefix (`> `, a list
 * indent). `rowStart` is the doc offset, past `from`, where the first new
 * row's cells start; `offsets` are its cells' content offsets in that row.
 */
export function blankRowsInsert(
  state: EditorState,
  model: TableModel,
  rowIdx: number,
  where: 'above' | 'below',
  count = 1,
): { from: number; insert: string; rowStart: number; offsets: number[] } {
  const sep = state.lineBreak
  const width = Math.max(1, model.columns)
  const { text, offsets } = rowLineText(Array.from({ length: width }, () => ''))
  const rows = Array.from({ length: count }, () => text)
  if (rowIdx === 0 || where === 'below') {
    // Below the header means below the delimiter row: the first body row.
    const anchor = rowIdx === 0 ? (model.delimiter ?? model.rows[0]!) : model.rows[rowIdx]!
    const line = state.doc.lineAt(anchor.from)
    const prefix = containerPrefix(state, anchor)
    return {
      from: line.to,
      insert: rows.map((row) => sep + prefix + row).join(''),
      rowStart: insertedLength(state, sep) + prefix.length,
      offsets,
    }
  }
  const anchor = model.rows[rowIdx]!
  const prefix = containerPrefix(state, anchor)
  return {
    from: state.doc.lineAt(anchor.from).from,
    insert: rows.map((row) => prefix + row + sep).join(''),
    rowStart: prefix.length,
    offsets,
  }
}

/**
 * The container marks before a table line's row node: `> ` in a blockquote
 * or callout, the indent in a list item. Never the header line's, which in
 * a list item holds the item marker; every caller passes a later line.
 */
function containerPrefix(state: EditorState, row: TableRowSpan): string {
  return state.sliceDoc(state.doc.lineAt(row.from).from, row.from)
}

/**
 * The pipe a row with no opening pipe (`c | d`) needs when its first cell is
 * written empty: ` | d` reads as a row that opens with a pipe, one cell
 * short (and a header that short is no table). The insert splice supplies
 * the same pipe for a new empty first cell. Null when `col` is not that cell,
 * `text` is not blank, or the row already opens with a pipe.
 */
export function openingPipeFor(
  span: TableRowSpan,
  col: number,
  text: string,
): { from: number; insert: string } | null {
  const first = span.cells[0]
  if (col !== 0 || !first || text.trim() !== '') return null
  const opened = span.pipes[0] !== undefined && span.pipes[0] < first.from
  return opened ? null : { from: span.from, insert: '|' }
}
