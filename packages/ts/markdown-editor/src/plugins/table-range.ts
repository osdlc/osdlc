/**
 * The cell-range selection of a rendered table: a rectangle of
 * cells from an anchor cell to a head cell, held on the outer state. Only
 * state lives here; the gestures, highlight and clipboard build on it.
 */

import {
  Annotation,
  type ChangeDesc,
  EditorSelection,
  type EditorState,
  MapMode,
  StateEffect,
  StateField,
  type TransactionSpec,
} from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { CellRect } from '@osdlc/gfm-table'
import { enclosing } from '../tree.ts'
import { type TableModel, tableModel } from './table-model.ts'

/**
 * Set on every outer transaction that carries a nested cell editor's edit,
 * or writes cells of a range (paste, Delete, typing over a range). Undo/redo
 * routed from a cell run `undo(outer)` and carry only their own
 * `undo`/`redo` user event, not this annotation.
 */
export const tableCellEdit = Annotation.define<true>()

/** A cell by row (header first, as in the widget) and column. */
export interface CellPoint {
  row: number
  col: number
}

/** A rectangular cell range. `table` is the `Table` node's start. */
export interface CellRange {
  table: number
  anchor: CellPoint
  head: CellPoint
}

export type { CellRect } from '@osdlc/gfm-table'

/** The range after `changes`; null when its table's start was deleted. */
export function mapCellRange(range: CellRange, changes: ChangeDesc): CellRange | null {
  const table = changes.mapPos(range.table, 1, MapMode.TrackDel)
  return table === null ? null : { ...range, table }
}

/**
 * Set (or, with null, clear) the cell range. Positions are in the new
 * document, and map through changes a filter appends (table padding).
 */
export const setCellRange = StateEffect.define<CellRange | null>({
  map: (range, changes) => range && mapCellRange(range, changes),
})

/**
 * The range, mapped through changes. A transaction that moves the
 * selection without setting the range clears it.
 */
export const cellRangeField = StateField.define<CellRange | null>({
  create: () => null,
  update(range, tr) {
    for (const effect of tr.effects) if (effect.is(setCellRange)) return effect.value
    if (!range) return null
    if (tr.selection && !tr.selection.eq(tr.startState.selection)) return null
    return tr.docChanged ? mapCellRange(range, tr.changes) : range
  },
})

/** True while a cell range is set. Cheap: does not resolve the table. */
export function cellRangeActive(state: EditorState): boolean {
  return (state.field(cellRangeField, false) ?? null) !== null
}

/** The `Table` node whose first line holds `pos`. */
export function tableAt(state: EditorState, pos: number): SyntaxNode | null {
  if (pos < 0 || pos > state.doc.length) return null
  // Inside a container the node starts after the line's prefix; the line's
  // end is inside it either way.
  const lineEnd = state.doc.lineAt(pos).to
  const table = enclosing(state, lineEnd, lineEnd, 'Table')
  return table && state.doc.lineAt(table.from).number === state.doc.lineAt(pos).number
    ? table
    : null
}

/** A range resolved against the tree, its points clamped into the table. */
export interface ResolvedRange {
  table: SyntaxNode
  model: TableModel
  anchor: CellPoint
  head: CellPoint
  rect: CellRect
}

/** The table's rendered width: the header's cell count, at least one. */
export function tableWidth(model: TableModel): number {
  return Math.max(1, model.columns)
}

function clampPoint(model: TableModel, point: CellPoint): CellPoint {
  return {
    row: Math.max(0, Math.min(point.row, model.rows.length - 1)),
    col: Math.max(0, Math.min(point.col, tableWidth(model) - 1)),
  }
}

/** The bounds of the rectangle two points span. */
export function rectOf(a: CellPoint, b: CellPoint): CellRect {
  return {
    top: Math.min(a.row, b.row),
    left: Math.min(a.col, b.col),
    bottom: Math.max(a.row, b.row),
    right: Math.max(a.col, b.col),
  }
}

/** The current range against the tree, or null when none is set or its table is gone. */
export function resolveCellRange(state: EditorState): ResolvedRange | null {
  const range = state.field(cellRangeField, false) ?? null
  if (!range) return null
  const table = tableAt(state, range.table)
  if (!table) return null
  const model = tableModel(state, table)
  if (model.rows.length === 0) return null
  const anchor = clampPoint(model, range.anchor)
  const head = clampPoint(model, range.head)
  return { table, model, anchor, head, rect: rectOf(anchor, head) }
}

/**
 * Source position standing for a cell: its content start. A padding cell
 * (no source) falls back to the row's last cell.
 */
export function cellSourcePos(model: TableModel, point: CellPoint): number {
  const row = model.rows[Math.min(point.row, model.rows.length - 1)]
  if (!row) return model.table.from
  const cell = row.cells[point.col] ?? row.cells[row.cells.length - 1]
  return cell?.content.from ?? row.from
}

/**
 * Select a range: the effect plus the outer cursor at the anchor cell's
 * source, so table commands and anchors act on the anchor cell.
 */
export function cellRangeSpec(
  state: EditorState,
  table: SyntaxNode,
  anchor: CellPoint,
  head: CellPoint,
): TransactionSpec {
  const model = tableModel(state, table)
  return {
    selection: EditorSelection.cursor(cellSourcePos(model, anchor)),
    effects: setCellRange.of({ table: table.from, anchor, head }),
    userEvent: 'select',
  }
}
