/**
 * Writing tables. Whole cells: the exact changes that put text into
 * a block of cells, growing the table when the block reaches past it. Paste
 * and typing over a range use it. Padding (the `tablePadding` option): an
 * edited table is padded with `padTable` once the cursor leaves it.
 */

import { ensureSyntaxTree } from '@codemirror/language'
import {
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  MapMode,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { endsWithEscape, escapeCell, padTable } from '@osdlc/gfm-table'
import { getOptions } from '../options.ts'
import { enclosing } from '../tree.ts'
import { type TableModel, tableModel } from './table-model.ts'
import { type CellRect, setCellRange, tableAt, tableCellEdit, tableWidth } from './table-range.ts'
import {
  blankRowsInsert,
  hasTrailingPipe,
  openingPipeFor,
  padRowSplice,
  tableLines,
} from './table-splices.ts'

/** Changes writing cells into a table, and where things land afterwards. */
export interface CellWritePlan {
  changes: ChangeSet
  /** The table's start in the new document. */
  table: number
  rect: CellRect
  /** The rect's top-left cell content, in the new document. */
  anchorFrom: number
  anchorTo: number
}

/**
 * Write `value(row, col)` into every cell of `rect`. When the rect reaches
 * past the table, it grows in three steps over scratch states: rows get the
 * missing cells (header, delimiter and closed rows to the new width), blank
 * rows are appended, then cells are written. The steps compose into one
 * change set, so the caller dispatches a single transaction.
 */
export function planCellWrites(
  state: EditorState,
  table: SyntaxNode,
  rect: CellRect,
  value: (row: number, col: number) => string,
): CellWritePlan | null {
  let current = state
  let total = ChangeSet.empty(state.doc.length)
  let tableFrom = table.from
  const advance = (specs: ChangeSpec[]): void => {
    if (specs.length === 0) return
    const set = current.changes(specs)
    current = current.update({ changes: set, filter: false }).state
    ensureSyntaxTree(current, current.doc.length, 5000)
    total = total.compose(set)
    tableFrom = set.mapPos(tableFrom, 1)
  }
  const model = (): TableModel | null => {
    const node = tableAt(current, tableFrom)
    return node ? tableModel(current, node) : null
  }

  let m = model()
  if (!m) return null
  const width = rect.right + 1
  const widen = width > tableWidth(m)
  const pads: ChangeSpec[] = []
  for (const { span, filler } of tableLines(m)) {
    const row = m.rows.indexOf(span)
    const inRect = row >= rect.top && row <= rect.bottom
    if (!inRect && !(widen && (row <= 0 || hasTrailingPipe(span)))) continue
    const pad = padRowSplice(current, span, width, filler)
    if (pad) pads.push({ from: pad.from, insert: pad.insert })
  }
  advance(pads)

  m = model()
  if (!m) return null
  const missing = rect.bottom + 1 - m.rows.length
  if (missing > 0) {
    const rows = blankRowsInsert(current, m, m.rows.length - 1, 'below', missing)
    advance([{ from: rows.from, insert: rows.insert }])
  }

  m = model()
  if (!m) return null
  const writes: ChangeSpec[] = []
  let anchorPad = 0
  let anchorPiped = false
  for (let r = rect.top; r <= rect.bottom; r++) {
    for (let c = rect.left; c <= rect.right; c++) {
      const row = m.rows[r]
      const cell = row?.cells[c]
      if (!row || !cell) continue
      let text = escapeCell(value(r, c))
      // A trailing backslash right before the closing pipe would escape it.
      const pad =
        endsWithEscape(text) && current.sliceDoc(cell.content.to, cell.content.to + 1) === '|'
      if (pad) text += ' '
      if (r === rect.top && c === rect.left && pad) anchorPad = 1
      if (current.sliceDoc(cell.content.from, cell.content.to) !== text) {
        writes.push({ from: cell.content.from, to: cell.content.to, insert: text })
        const pipe = openingPipeFor(row, c, text)
        if (pipe) {
          writes.push(pipe)
          if (r === rect.top && c === rect.left) anchorPiped = pipe.from === cell.content.from
        }
      }
    }
  }
  const anchor = m.rows[rect.top]?.cells[rect.left]?.content
  const fill = current.changes(writes)
  return {
    changes: total.compose(fill),
    table: fill.mapPos(tableFrom, 1),
    rect,
    // A pipe opened at the anchor's own start goes before it, not into it.
    anchorFrom: anchor ? fill.mapPos(anchor.from, anchorPiped ? 1 : -1) : fill.mapPos(tableFrom, 1),
    anchorTo: anchor ? fill.mapPos(anchor.to, 1) - anchorPad : fill.mapPos(tableFrom, 1),
  }
}

/** The transaction for a plan: one undo step that selects the written block. */
export function cellWritesSpec(plan: CellWritePlan, userEvent: string): TransactionSpec {
  const { rect } = plan
  return {
    changes: plan.changes,
    selection: EditorSelection.cursor(plan.anchorFrom),
    effects: setCellRange.of({
      table: plan.table,
      anchor: { row: rect.top, col: rect.left },
      head: { row: rect.bottom, col: rect.right },
    }),
    userEvent,
    annotations: tableCellEdit.of(true),
    scrollIntoView: true,
  }
}

// ── Padding ─────────────────────────────────────────────────────────────────

/**
 * The `tablePadding` option's value; see `MutableOptions.tablePadding` in `options.ts`.
 *
 * @experimental
 */
export type TablePadding = boolean | { maxColumnWidth: number }

/** The column cap `tablePadding: true` uses, in display columns. */
const DEFAULT_PAD_WIDTH = 40

/** The `padTable` options in effect, or null when padding is off or its cap is invalid. */
function padOptions(state: EditorState): { maxColumnWidth: number } | null {
  const padding = getOptions(state).tablePadding
  if (!padding) return null
  if (padding === true) return { maxColumnWidth: DEFAULT_PAD_WIDTH }
  const cap = padding.maxColumnWidth
  // padTable throws on any other cap, and a throw here would block the cursor from leaving.
  return Number.isInteger(cap) && cap > 0 ? padding : null
}

const ROW_NODES = new Set(['TableHeader', 'TableDelimiter', 'TableRow'])

/**
 * The changes that pad `table` with `padTable`. Each row line's container
 * prefix (`> `, a list indent) is cut off, the rows are padded together, and
 * each prefix goes back on its line. Every row is cut at the smallest column
 * any row starts at; the spaces a row has past it go to `padTable`, which
 * gives every row the header's indent. Only the differing bytes inside each
 * row line change.
 */
function tablePadChanges(
  state: EditorState,
  table: SyntaxNode,
  options: { maxColumnWidth: number },
): ChangeSpec[] {
  const rows: { line: number; row: number; to: number }[] = []
  for (let child = table.firstChild; child; child = child.nextSibling) {
    if (!ROW_NODES.has(child.name)) continue
    const line = state.doc.lineAt(child.from)
    rows.push({ line: line.from, row: child.from, to: line.to })
  }
  if (rows.length === 0) return []
  const column = Math.min(...rows.map(({ line, row }) => row - line))
  const starts = rows.map(({ line }) => line + column)
  // Past the cut, a row's prefix must be indent only, or a container mark would go to padTable.
  if (rows.some(({ row }, i) => !/^ *$/.test(state.sliceDoc(starts[i], row)))) return []
  const old = rows.map(({ to }, i) => state.sliceDoc(starts[i], to))
  const padded = padTable(old.join('\n'), options).split('\n')
  // padTable keeps the line count; bail out rather than misplace bytes if not.
  if (padded.length !== old.length) return []
  const changes: ChangeSpec[] = []
  for (let i = 0; i < old.length; i++) {
    const before = old[i]!
    const after = padded[i]!
    if (before === after) continue
    let start = 0
    while (start < before.length && start < after.length && before[start] === after[start]) start++
    let end = before.length
    let endAfter = after.length
    while (end > start && endAfter > start && before[end - 1] === after[endAfter - 1]) {
      end--
      endAfter--
    }
    changes.push({
      from: starts[i]! + start,
      to: starts[i]! + end,
      insert: after.slice(start, endAfter),
    })
  }
  return changes
}

/** The `Table` on `pos`'s line; inside a container the line's end is in it. */
function tableOnLine(state: EditorState, pos: number): SyntaxNode | null {
  const { to } = state.doc.lineAt(pos)
  return enclosing(state, to, to, 'Table')
}

/** True when any selection head is on one of `table`'s lines. */
function holdsHead(state: EditorState, table: SyntaxNode): boolean {
  const first = state.doc.lineAt(table.from).number
  const last = state.doc.lineAt(table.to).number
  return state.selection.ranges.some(({ head }) => {
    const line = state.doc.lineAt(head).number
    return line >= first && line <= last
  })
}

/** A local user edit, other than undo and redo, marks the tables it touches for padding. */
function marksTables(tr: Transaction): boolean {
  return (
    tr.docChanged &&
    tr.annotation(Transaction.userEvent) !== undefined &&
    !tr.annotation(Transaction.remote) &&
    !tr.isUserEvent('undo') &&
    !tr.isUserEvent('redo')
  )
}

/**
 * The tables waiting for padding after `tr`, each as the start of its first
 * line: `before` mapped through the changes, plus the tables `tr` edits.
 */
function unpaddedAfter(tr: Transaction, before: readonly number[]): number[] {
  const out = new Set<number>()
  for (const pos of before) {
    const mapped = tr.changes.mapPos(pos, 1, MapMode.TrackAfter)
    if (mapped !== null) out.add(mapped)
  }
  if (marksTables(tr)) {
    const { startState } = tr
    tr.changes.iterChangedRanges((fromA, toA) => {
      for (const pos of [fromA, toA]) {
        const table = tableOnLine(startState, pos)
        if (table) out.add(tr.changes.mapPos(startState.doc.lineAt(table.from).from, 1))
      }
    })
  }
  return [...out]
}

/** Replaces the waiting tables, in the transaction's final positions. */
const setUnpadded = StateEffect.define<readonly number[]>()

/** Tables edited since they were last padded. */
const unpaddedField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setUnpadded)) return effect.value
    if (!padOptions(tr.startState)) return value.length === 0 ? value : []
    if (value.length === 0 && !marksTables(tr)) return value
    return unpaddedAfter(tr, value)
  },
})

/**
 * Pads an edited table in the transaction that takes the selection head off
 * its lines, as one change set appended to it. Padding waits for the cursor
 * to leave: while a cell is being typed in, a space at the end of its text
 * is the user's, and padding would trim it. Undo and redo that leave a table
 * drop it unpadded, so an undone padding stays undone. Remote transactions
 * are left alone; the next local one pads.
 */
const padOnLeave = EditorState.transactionFilter.of((tr) => {
  const options = padOptions(tr.startState)
  if (!options || tr.startState.readOnly || (!tr.docChanged && !tr.selection)) return tr
  if (tr.isUserEvent('input.type.compose') || tr.annotation(Transaction.remote)) return tr
  const before = tr.startState.field(unpaddedField, false)
  if (!before || (before.length === 0 && !marksTables(tr))) return tr
  const waiting = unpaddedAfter(tr, before)
  const { state } = tr
  const kept: number[] = []
  const left: SyntaxNode[] = []
  for (const pos of waiting) {
    const table = tableOnLine(state, pos)
    if (table && holdsHead(state, table)) kept.push(pos)
    else if (table && !left.some((t) => t.from === table.from)) left.push(table)
  }
  if (kept.length === waiting.length) return tr
  const restoring = tr.isUserEvent('undo') || tr.isUserEvent('redo')
  const pads = state.changes(
    restoring ? [] : left.flatMap((table) => tablePadChanges(state, table, options)),
  )
  return [
    tr,
    {
      changes: pads,
      sequential: true,
      effects: setUnpadded.of(kept.map((pos) => pads.mapPos(pos, 1))),
    },
  ]
})

/** The `tablePadding` machinery; inert while the option is off. */
export const tablePadding: Extension = [unpaddedField, padOnLeave]
