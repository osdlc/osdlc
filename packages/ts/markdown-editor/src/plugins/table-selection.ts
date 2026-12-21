/**
 * Cell-range selection on the outer view: the drag and Shift+click
 * gestures, the highlight, range keys, typing over a range, and the
 * clipboard. The range itself lives in `table-range.ts`; a range starts from
 * a cell editor through `table-cell-editor.ts`.
 */

import { EditorSelection, type Extension, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { cellTextFromSource } from '@osdlc/gfm-table'
import {
  cellEditingOn,
  domCell,
  leaveTableAt,
  openCellEditorAtHead,
  openCellPoint,
  selectCellRange,
  stateEditable,
  tableOfWidget,
  widgetOfTable,
} from './table-cell-editor.ts'
import {
  clipboardText,
  gridFromClipboard,
  htmlFromGrid,
  markdownOf,
  pasteRect,
  tsvFromGrid,
} from './table-clipboard.ts'
import { openingPipeFor } from './table-splices.ts'
import { cellWritesSpec, planCellWrites } from './table-writes.ts'
import {
  type CellPoint,
  cellRangeField,
  cellRangeSpec,
  cellSourcePos,
  rectOf,
  type ResolvedRange,
  resolveCellRange,
  setCellRange,
  tableCellEdit,
  tableWidth,
} from './table-range.ts'

const SELECTED = 'cm-table-cell-selected'

// ── Gestures ────────────────────────────────────────────────────────────────

/** The cell (header-first row, column) a DOM node sits in, within `wrap`'s own table. */
export function cellPointAt(wrap: HTMLElement, target: EventTarget | null): CellPoint | null {
  const el = target instanceof Element ? target : null
  const cell = el?.closest('td,th')
  const tr = cell?.closest('tr')
  if (!cell || !tr || !wrap.contains(tr)) return null
  const row = Array.from(wrap.querySelectorAll('tr')).indexOf(tr)
  const col = Array.from(tr.children).indexOf(cell)
  return row < 0 || col < 0 ? null : { row, col }
}

/**
 * Track a press that started on cell `start`. Moving into another cell
 * selects the range between them (closing a cell editor); moving on keeps
 * the head under the pointer. A release without that runs `onClick`.
 */
export function trackCellDrag(
  view: EditorView,
  wrap: HTMLElement,
  start: CellPoint,
  onClick?: () => void,
): void {
  let table: SyntaxNode | null = null
  let last: CellPoint = start
  const move = (event: MouseEvent): void => {
    const point = cellPointAt(wrap, event.target)
    if (!point || (point.row === last.row && point.col === last.col)) return
    last = point
    // Looked up on every move: a padding change can shift the table's offsets.
    const found = tableOfWidget(view, wrap)
    if (!found) return
    table = found
    event.preventDefault()
    selectCellRange(view, table, start, point)
  }
  const up = (): void => {
    window.removeEventListener('mousemove', move, true)
    window.removeEventListener('mouseup', up, true)
    if (!table) onClick?.()
  }
  window.addEventListener('mousemove', move, true)
  window.addEventListener('mouseup', up, true)
}

/**
 * Shift+click on a cell of `wrap`: a range from the active cell (the range
 * anchor or the open cell editor's cell) in the same table. False when there
 * is no active cell there.
 */
export function extendRangeTo(view: EditorView, wrap: HTMLElement, point: CellPoint): boolean {
  const table = tableOfWidget(view, wrap)
  if (!table) return false
  const range = resolveCellRange(view.state)
  const open = openCellPoint(view)
  const anchor =
    range && range.table.from === table.from
      ? range.anchor
      : open && open.table.from === table.from
        ? open.point
        : null
  if (!anchor) return false
  selectCellRange(view, table, anchor, point)
  return true
}

// ── Highlight ───────────────────────────────────────────────────────────────

const painted = new WeakMap<EditorView, HTMLElement[]>()

/** Put the selected class on exactly the range's rendered cells. */
function paint(view: EditorView): void {
  const before = painted.get(view) ?? []
  const range = resolveCellRange(view.state)
  if (!range && before.length === 0) return
  const after: HTMLElement[] = []
  const wrap = range && widgetOfTable(view, range.table)
  if (range && wrap) {
    const { top, left, bottom, right } = range.rect
    for (let r = top; r <= bottom; r++) {
      for (let c = left; c <= right; c++) {
        const cell = domCell(wrap, r, c)
        if (cell) after.push(cell)
      }
    }
  }
  for (const cell of before) if (!after.includes(cell)) cell.classList.remove(SELECTED)
  for (const cell of after) cell.classList.add(SELECTED)
  painted.set(view, after)
}

/** Repaints after every update, and drops a range whose table is gone. */
const highlighter = EditorView.updateListener.of((update) => {
  const { view } = update
  paint(view)
  if (update.state.field(cellRangeField, false) && !resolveCellRange(update.state)) {
    queueMicrotask(() => {
      if (view.state.field(cellRangeField, false) && !resolveCellRange(view.state)) {
        view.dispatch({ effects: setCellRange.of(null) })
      }
    })
  }
})

// ── Keys ────────────────────────────────────────────────────────────────────

type Dir = 'left' | 'right' | 'up' | 'down'

function step(point: CellPoint, dir: Dir): CellPoint {
  return {
    row: point.row + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0),
    col: point.col + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0),
  }
}

/** Shift+Arrow: move the head one cell, inside the table. */
function grow(view: EditorView, dir: Dir): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  const next = step(range.head, dir)
  if (next.row < 0 || next.row >= range.model.rows.length) return true
  if (next.col < 0 || next.col >= tableWidth(range.model)) return true
  view.dispatch(cellRangeSpec(view.state, range.table, range.anchor, next))
  return true
}

/** Arrow: collapse onto the head cell; with cell editing, open its editor. */
function collapse(view: EditorView): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  view.dispatch({
    selection: EditorSelection.cursor(cellSourcePos(range.model, range.head)),
    effects: setCellRange.of(null),
    scrollIntoView: true,
    userEvent: 'select',
  })
  if (cellEditingOn(view.state)) openCellEditorAtHead(view)
  return true
}

/** Escape: clear the range and leave the table below, as Escape in a cell does. */
function clear(view: EditorView): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  // Leaving moves the selection, which clears the range.
  leaveTableAt(view, range.table.from, range.table.to, 'below')
  return true
}

/** Delete/Backspace: empty every selected cell, one undo step; the range stays. */
function clearCells(view: EditorView, userEvent = 'delete'): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  if (!stateEditable(view.state)) return true
  const { model, rect } = range
  const changes: ({ from: number; to: number } | { from: number; insert: string })[] = []
  for (let r = rect.top; r <= rect.bottom; r++) {
    for (let c = rect.left; c <= rect.right; c++) {
      const row = model.rows[r]
      const cell = row?.cells[c]
      if (!row || !cell || cell.content.to <= cell.content.from) continue
      changes.push(cell.content)
      const pipe = openingPipeFor(row, c, '')
      if (pipe) changes.push(pipe)
    }
  }
  if (changes.length === 0) return true
  const set = view.state.changes(changes)
  view.dispatch({
    changes: set,
    selection: EditorSelection.cursor(set.mapPos(cellSourcePos(model, range.anchor), -1)),
    effects: setCellRange.of({
      table: set.mapPos(range.table.from, 1),
      anchor: range.anchor,
      head: range.head,
    }),
    userEvent,
    annotations: tableCellEdit.of(true),
  })
  return true
}

/** Mod-A: every cell of the range's table. */
function selectTable(view: EditorView): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  const last = { row: range.model.rows.length - 1, col: tableWidth(range.model) - 1 }
  view.dispatch(cellRangeSpec(view.state, range.table, { row: 0, col: 0 }, last))
  return true
}

const rangeKeymap = keymap.of([
  ...(['left', 'right', 'up', 'down'] as const).map((dir) => ({
    key: `Arrow${dir[0]!.toUpperCase()}${dir.slice(1)}`,
    run: collapse,
    shift: (view: EditorView) => grow(view, dir),
  })),
  { key: 'Escape', run: clear },
  { key: 'Delete', run: (view: EditorView) => clearCells(view) },
  { key: 'Backspace', run: (view: EditorView) => clearCells(view) },
  { key: 'Mod-a', run: selectTable },
])

/**
 * A printable key over a range replaces the anchor cell's text, as in a
 * spreadsheet, and editing continues there (in its cell editor with cell
 * editing, in the source otherwise).
 */
const typeOverRange = EditorView.inputHandler.of((view, _from, _to, text) => {
  const range = resolveCellRange(view.state)
  if (!range || view.composing || !stateEditable(view.state) || /[\r\n]/.test(text)) return false
  const { anchor } = range
  const plan = planCellWrites(view.state, range.table, rectOf(anchor, anchor), () => text)
  if (!plan) return false
  view.dispatch({
    changes: plan.changes,
    selection: EditorSelection.cursor(plan.anchorTo),
    effects: setCellRange.of(null),
    userEvent: 'input.type',
    annotations: tableCellEdit.of(true),
    scrollIntoView: true,
  })
  if (cellEditingOn(view.state)) openCellEditorAtHead(view)
  return true
})

// ── Clipboard ───────────────────────────────────────────────────────────────

/** A rendered cell's visible text: KaTeX's MathML twin dropped, images as their alt. */
function shownText(cell: HTMLElement | null): string | null {
  if (!cell) return null
  const copy = cell.cloneNode(true) as HTMLElement
  for (const twin of copy.querySelectorAll('.katex-mathml')) twin.remove()
  for (const img of copy.querySelectorAll('img')) img.replaceWith(img.getAttribute('alt') ?? '')
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The range's cells as markdown text and as shown text. */
function rangeTexts(
  view: EditorView,
  range: ResolvedRange,
): { source: string[][]; shown: string[][] } {
  const { model, rect } = range
  const wrap = widgetOfTable(view, range.table)
  const source: string[][] = []
  const shown: string[][] = []
  for (let r = rect.top; r <= rect.bottom; r++) {
    const sourceRow: string[] = []
    const shownRow: string[] = []
    for (let c = rect.left; c <= rect.right; c++) {
      const cell = model.rows[r]?.cells[c]
      const text = cell
        ? cellTextFromSource(view.state.sliceDoc(cell.content.from, cell.content.to)).text
        : ''
      sourceRow.push(text)
      shownRow.push((wrap && shownText(domCell(wrap, r, c))) ?? text)
    }
    source.push(sourceRow)
    shown.push(shownRow)
  }
  return { source, shown }
}

function copyRange(view: EditorView, event: ClipboardEvent): boolean {
  const range = resolveCellRange(view.state)
  if (!range || !event.clipboardData) return false
  const { source, shown } = rangeTexts(view, range)
  event.clipboardData.setData('text/plain', tsvFromGrid(source))
  event.clipboardData.setData('text/html', htmlFromGrid(shown, source, range.rect.top === 0))
  event.preventDefault()
  return true
}

/** Paste over a range: fill from its top-left, or every cell for a one-cell clipboard. */
function pasteOverRange(view: EditorView, event: ClipboardEvent): boolean {
  const range = resolveCellRange(view.state)
  if (!range) return false
  event.preventDefault()
  if (!stateEditable(view.state)) return true
  const data = clipboardText(event.clipboardData)
  const grid = gridFromClipboard(data, markdownOf(view.state)) ?? (data.text ? [[data.text]] : null)
  if (!grid) return true
  const { rect } = range
  const sameSize =
    grid.length === rect.bottom - rect.top + 1 && grid[0]!.length === rect.right - rect.left + 1
  const target = pasteRect(grid, { row: rect.top, col: rect.left }, sameSize ? undefined : rect)
  const plan = planCellWrites(view.state, range.table, target.rect, target.value)
  if (plan) view.dispatch(cellWritesSpec(plan, 'input.paste'))
  return true
}

const clipboardHandlers = EditorView.domEventHandlers({
  copy: (event, view) => copyRange(view, event),
  cut: (event, view) => {
    if (!copyRange(view, event)) return false
    clearCells(view, 'delete.cut')
    return true
  },
  paste: (event, view) => pasteOverRange(view, event),
})

/** Hides the outer cursor while a range stands in for it. */
const rangeAttributes = EditorView.editorAttributes.compute(
  [cellRangeField],
  (state): Record<string, string> =>
    state.field(cellRangeField) ? { class: 'cm-table-range-active' } : {},
)

/** The outer-view half of cell-range selection. */
export function tableCellSelection(): Extension {
  return [
    cellRangeField,
    highlighter,
    rangeAttributes,
    Prec.highest([rangeKeymap, clipboardHandlers, typeOverRange]),
  ]
}
