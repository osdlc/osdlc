/**
 * Rendered tables. In live mode an inactive GFM `Table` node is
 * replaced by a {@link TableWidget} through the shared block-replace seam; a
 * selected table stays rendered and edits through a per-cell editor
 * (`table-cell-editor.ts`, `tableEditing: 'cell'`, the default) unless the
 * selection reached it outside one; with `tableEditing: 'source'` it shows its
 * source with `cm-table-line` chrome.
 * Tab/Enter navigate cells and the `table.*` commands edit structure.
 * Geometry is read from the tree in `table-model.ts`. Row and cell string
 * handling, including byte splices, is `@osdlc/gfm-table`;
 * `table-splices.ts` applies it to the document. Cell ranges with their
 * clipboard are in `table-selection.ts`. Every structural decision reads the Lezer
 * tree, and every edit splices exactly the bytes it covers: the
 * rest of the document, the table's other cells included, stays
 * byte-identical (swap writer).
 */

import { syntaxTree } from '@codemirror/language'
import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  Prec,
  type StateCommand,
  Text,
  Transaction,
} from '@codemirror/state'
import { EditorView, keymap, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { insertedLength } from '../commands.ts'
import { activeLines } from '../decorations.ts'
import { getOptions } from '../options.ts'
import { getMode } from '../state.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { type FindingMark, findingMarks } from '../findings.ts'
import { defineEditorPlugin } from '../plugin.ts'
import {
  cellEditingOn,
  closeCellEditor,
  openCellEditor,
  openCellEditorAtHead,
  stateEditable,
  tableCellEditing,
  tableOfWidget,
  tableSourceShown,
  updateHostedTable,
} from './table-cell-editor.ts'
import {
  columnIndexAt,
  hydrateTableCells,
  mathEnabled,
  renderTableHtml,
  rowIndexAt,
  type TableModel,
  tableModel,
  type TableRowSpan,
  tableAtSelection,
  tableImageUrls,
  tablePos,
  tableSource,
} from './table-model.ts'
import {
  blankRowsInsert,
  deleteCellSplice,
  insertCellSplice,
  type LineSplice,
  padRowSplice,
  rowLineText,
  tableLines,
} from './table-splices.ts'
import { cellRangeActive, setCellRange } from './table-range.ts'
import { cellPointAt, extendRangeTo, tableCellSelection, trackCellDrag } from './table-selection.ts'
import { tablePadding } from './table-writes.ts'
import { blockReplace } from './widget-support.ts'

export {
  type ColumnAlign,
  renderTableHtml,
  TABLE_HTML_CACHE_CHARS,
  TABLE_HTML_CACHE_MAX,
  type TableCellSpan,
  tableHtmlCache,
  type TableModel,
  tableModel,
  type TableRowSpan,
} from './table-model.ts'

// ── Commands (StateCommands, shared by the keymap and the catalogue) ────────

function moveCursor(
  state: EditorState,
  dispatch: (tr: ReturnType<typeof state.update>) => void,
  pos: number,
): true {
  dispatch(
    state.update({
      selection: EditorSelection.cursor(pos),
      scrollIntoView: true,
      userEvent: 'select',
    }),
  )
  return true
}

/**
 * Insert a blank row below `rowIdx` (`'below'`) or above it (`'above'`),
 * cursor at `focusCol`'s content start. See {@link blankRowsInsert}.
 */
function insertBlankRow(
  state: EditorState,
  dispatch: (tr: ReturnType<typeof state.update>) => void,
  model: TableModel,
  rowIdx: number,
  where: 'above' | 'below',
  focusCol: number,
): boolean {
  const { from, insert, rowStart, offsets } = blankRowsInsert(state, model, rowIdx, where)
  const offset = offsets[Math.min(focusCol, offsets.length - 1)] ?? 1
  dispatch(
    state.update({
      changes: { from, insert },
      selection: EditorSelection.cursor(from + rowStart + offset),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** Delete the table's lines entirely, swallowing one adjacent line break. */
function deleteTableLines(
  state: EditorState,
  dispatch: (tr: ReturnType<typeof state.update>) => void,
  table: SyntaxNode,
): boolean {
  const first = state.doc.lineAt(table.from)
  const last = state.doc.lineAt(table.to)
  const from =
    first.number > 1 && last.number === state.doc.lines
      ? state.doc.line(first.number - 1).to
      : first.from
  const to = last.number < state.doc.lines ? state.doc.line(last.number + 1).from : last.to
  dispatch(
    state.update({
      changes: { from, to },
      selection: EditorSelection.cursor(from),
      scrollIntoView: true,
      userEvent: 'delete',
    }),
  )
  return true
}

/**
 * Guarded entry: the enclosing table's model and the selection head on its
 * row (see {@link tablePos}), or null when not applicable.
 */
function editableTable(
  state: EditorState,
): { table: SyntaxNode; model: TableModel; pos: number } | null {
  if (state.readOnly) return null
  const table = tableAtSelection(state)
  if (!table) return null
  const model = tableModel(state, table)
  return { table, model, pos: tablePos(state, model, state.selection.main.head) }
}

export const insertRowAbove: StateCommand = ({ state, dispatch }) => {
  const found = editableTable(state)
  if (!found) return false
  const { model, pos } = found
  return insertBlankRow(state, dispatch, model, rowIndexAt(model, pos), 'above', 0)
}

export const insertRowBelow: StateCommand = ({ state, dispatch }) => {
  const found = editableTable(state)
  if (!found) return false
  const { model, pos } = found
  return insertBlankRow(state, dispatch, model, rowIndexAt(model, pos), 'below', 0)
}

/**
 * Delete the cursor's body row. On the header (or delimiter) row the whole
 * table goes — a table cannot survive without its header.
 */
export const deleteRow: StateCommand = ({ state, dispatch }) => {
  const found = editableTable(state)
  if (!found) return false
  const { model, table, pos } = found
  const rowIdx = rowIndexAt(model, pos)
  if (rowIdx === 0) return deleteTableLines(state, dispatch, table)
  const line = state.doc.lineAt(model.rows[rowIdx]!.from)
  const from = line.number > 1 ? state.doc.line(line.number - 1).to : line.from
  const to = line.number > 1 ? line.to : Math.min(line.to + 1, state.doc.length)
  dispatch(
    state.update({
      changes: { from, to },
      selection: EditorSelection.cursor(Math.min(from, state.doc.length)),
      scrollIntoView: true,
      userEvent: 'delete',
    }),
  )
  return true
}

// ── Column splices ──────────────────────────────────────────────────────────
//
// A column edit is one raw-byte splice per table line at that line's own
// column boundary. Nothing else on the line moves: other cells' padding, the
// presence of a leading or trailing pipe, ragged widths. No line is ever
// rebuilt, so the swap-writer invariant holds at cell granularity.

/** A {@link LineSplice} whose change may be several edits on its line. */
type ColumnSplice = Omit<LineSplice, 'change'> & { change: ChangeSpec | null }

/**
 * Apply one {@link ColumnSplice} per table line as a single transaction; the
 * cursor follows the splice on `pos`'s line.
 */
function editColumns(
  state: EditorState,
  dispatch: (tr: ReturnType<typeof state.update>) => void,
  model: TableModel,
  splice: (span: TableRowSpan, filler: string) => ColumnSplice,
  pos = state.selection.main.head,
): boolean {
  const changes: ChangeSpec[] = []
  let focus: ColumnSplice = { change: null, anchor: pos, offset: 0 }
  for (const { span, filler } of tableLines(model)) {
    const result = splice(span, filler)
    if (result.change) changes.push(result.change)
    if (pos >= span.from) focus = result
  }
  const set = state.changes(changes)
  dispatch(
    state.update({
      changes: set,
      selection: EditorSelection.cursor(set.mapPos(focus.anchor, -1) + focus.offset),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** The splice that inserts a blank column at index `at`, for {@link editColumns}. */
function columnInsert(
  state: EditorState,
  model: TableModel,
  at: number,
): (span: TableRowSpan, filler: string) => LineSplice {
  return (span, filler) => {
    const inserted = insertCellSplice(state, span, at, filler)
    // Appending past a header or delimiter with no closing pipe: the plain
    // splice leaves such a row alone, which leaves the table as narrow as
    // it was. Close the row and add the cell, as padding does.
    if (inserted.change || (span !== model.rows[0] && span !== model.delimiter)) return inserted
    const pad = padRowSplice(state, span, at + 1, filler)
    if (!pad) return inserted
    return {
      change: { from: pad.from, insert: pad.insert },
      anchor: pad.from,
      offset: pad.contents[pad.contents.length - 1] ?? 0,
    }
  }
}

function insertColumn(side: 'left' | 'right'): StateCommand {
  return ({ state, dispatch }) => {
    const found = editableTable(state)
    if (!found) return false
    const { model, pos } = found
    const col = columnIndexAt(model, pos)
    const at = side === 'left' ? col : col + 1
    return editColumns(state, dispatch, model, columnInsert(state, model, at), pos)
  }
}

export const insertColumnLeft: StateCommand = insertColumn('left')
export const insertColumnRight: StateCommand = insertColumn('right')

/** Delete the cursor's column; deleting the only column deletes the table. */
export const deleteColumn: StateCommand = ({ state, dispatch }) => {
  const found = editableTable(state)
  if (!found) return false
  const { model, table, pos } = found
  if (model.columns <= 1) return deleteTableLines(state, dispatch, table)
  const col = Math.min(columnIndexAt(model, pos), model.columns - 1)
  const splice = (span: TableRowSpan): ColumnSplice => {
    const removed = deleteCellSplice(span, col)
    const { change } = removed
    const cell = span.cells[col]
    const last = span.cells[span.cells.length - 1]
    if (model.columns !== 2 || !change || !cell || !last) return removed
    // A one-column row needs a closing pipe: Lezer reads no table from rows
    // with no pipe (`a | b` less a cell and its pipe) or only an opening one
    // (`| a | b` less a cell). When the splice leaves none, the last cell
    // goes alone, keeping the pipe before it as the closer (`a |`); the
    // first cell's removal gets a closing pipe after the cell that stays.
    const text = state.sliceDoc(span.from, span.to)
    const kept =
      text.slice(0, change.from - span.from) + text.slice((change.to ?? change.from) - span.from)
    if (/(^|[^\\])\|\s*$/.test(kept)) return removed
    if (cell === last) return { ...removed, change: { from: cell.from, to: cell.to } }
    return { ...removed, change: [change, { from: last.to, insert: ' |' }] }
  }
  return editColumns(state, dispatch, model, splice, pos)
}

/**
 * Rewrite the delimiter-row cell for the cursor's column. Left is the
 * explicit `:---` (not the bare `---`), so the chosen alignment survives
 * later edits unambiguously.
 */
function alignColumn(spec: string): StateCommand {
  return ({ state, dispatch }) => {
    const found = editableTable(state)
    if (!found) return false
    const { delimiter } = found.model
    if (!delimiter || delimiter.cells.length === 0) return false
    const col = Math.min(columnIndexAt(found.model, found.pos), delimiter.cells.length - 1)
    const cell = delimiter.cells[col]!
    if (state.sliceDoc(cell.content.from, cell.content.to) === spec) return true
    dispatch(
      state.update({
        changes: { from: cell.content.from, to: cell.content.to, insert: spec },
        userEvent: 'input',
      }),
    )
    return true
  }
}

export const alignColumnLeft: StateCommand = alignColumn(':---')
export const alignColumnCenter: StateCommand = alignColumn(':---:')
export const alignColumnRight: StateCommand = alignColumn('---:')

/**
 * Insert a two-column skeleton (empty header, delimiter, one body row) on its
 * own lines at the cursor's line, blank-line separated from non-empty
 * neighbors; cursor lands in the first header cell.
 */
export const insertTable: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false
  const sep = state.lineBreak
  const header = rowLineText(['', ''])
  const skeleton = [header.text, '| --- | --- |', rowLineText(['', '']).text].join(sep)
  const line = state.doc.lineAt(state.selection.main.head)
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null
  let insertPos: number
  let prefix: string
  if (line.length === 0) {
    const prev = line.number > 1 ? state.doc.line(line.number - 1) : null
    insertPos = line.from
    prefix = prev && prev.length > 0 ? sep : ''
  } else {
    insertPos = line.to
    prefix = sep + sep
  }
  const suffix = next && next.length > 0 ? sep : ''
  dispatch(
    state.update({
      changes: { from: insertPos, insert: `${prefix}${skeleton}${suffix}` },
      selection: EditorSelection.cursor(
        insertPos + insertedLength(state, prefix) + header.offsets[0]!,
      ),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

// ── Cell navigation (keymap) ────────────────────────────────────────────────

/** Tab: next cell in reading order; on the last cell, append a row and enter it. */
export const tableTabNext: StateCommand = ({ state, dispatch }) => {
  const table = tableAtSelection(state)
  if (!table) return false
  const model = tableModel(state, table)
  const cells = model.rows.flatMap((row) => row.cells)
  if (cells.length === 0) return false
  const pos = tablePos(state, model, state.selection.main.head)
  let current = -1
  for (let i = 0; i < cells.length; i++) {
    if (pos >= cells[i]!.from) current = i
  }
  const target = current + 1
  if (target < cells.length) return moveCursor(state, dispatch, cells[target]!.content.from)
  if (state.readOnly) return false
  return insertBlankRow(state, dispatch, model, model.rows.length - 1, 'below', 0)
}

/** Shift-Tab: previous cell; the first cell stays put (never dedents the table). */
export const tableTabPrev: StateCommand = ({ state, dispatch }) => {
  const table = tableAtSelection(state)
  if (!table) return false
  const model = tableModel(state, table)
  const cells = model.rows.flatMap((row) => row.cells)
  if (cells.length === 0) return false
  const pos = tablePos(state, model, state.selection.main.head)
  let current = 0
  for (let i = 0; i < cells.length; i++) {
    if (pos >= cells[i]!.from) current = i
  }
  return moveCursor(state, dispatch, cells[Math.max(0, current - 1)]!.content.from)
}

/** Enter: same column, next row; from the last row, insert a row below and enter it. */
export const tableEnterRow: StateCommand = ({ state, dispatch }) => {
  const table = tableAtSelection(state)
  if (!table) return false
  const model = tableModel(state, table)
  const pos = tablePos(state, model, state.selection.main.head)
  const rowIdx = rowIndexAt(model, pos)
  // `columnIndexAt`, not the row's cells: the delimiter line maps to the
  // header row, every header cell starts before a delimiter position, and a
  // plain cell lookup would always answer the last column.
  const col = columnIndexAt(model, pos)
  const nextRow = model.rows[rowIdx + 1]
  if (nextRow && nextRow.cells.length > 0) {
    const cell = nextRow.cells[Math.min(col, nextRow.cells.length - 1)]!
    return moveCursor(state, dispatch, cell.content.from)
  }
  if (state.readOnly) return false
  return insertBlankRow(state, dispatch, model, model.rows.length - 1, 'below', col)
}

// ── The rendered widget ─────────────────────────────────────────────────────

/**
 * Press on a rendered cell. In `'cell'` editing the cell editor opens there
 * (not in a read-only view); otherwise, on release, the cursor goes to that
 * cell's source content start. A drag into another cell selects a cell range instead, and
 * Shift+press extends the range from the active cell. A padding cell of a
 * short row first gets its source: the row's missing cells are appended up
 * to it in one change.
 */
function handleCellClick(view: EditorView, container: HTMLElement, event: MouseEvent): void {
  if (event.button !== 0) return
  const point = cellPointAt(container, event.target)
  if (!point) return
  // A press inside an open cell editor belongs to it, until it drags out.
  if (event.target instanceof Element && event.target.closest('.cm-table-cell-editing')) {
    trackCellDrag(view, container, point)
    return
  }
  if (event.shiftKey && extendRangeTo(view, container, point)) {
    event.preventDefault()
    return
  }
  const cellMode = cellEditingOn(view.state)
  const editable = stateEditable(view.state)
  const table = tableOfWidget(view, container)
  if (!table) return
  const model = tableModel(view.state, table)
  const short = model.rows[point.row]
  if (short && point.col >= short.cells.length && editable) {
    event.preventDefault()
    if (cellMode) closeCellEditor(view)
    fillPaddingCells(view, short, point.col)
    if (!cellMode || !openCellEditorAtHead(view)) view.focus()
    return
  }
  event.preventDefault()
  if (cellMode) {
    // Read-only: no cell editor, but a drag still selects cells to copy.
    if (editable) {
      openCellEditor(view, container, point.row, point.col, { x: event.clientX, y: event.clientY })
    }
    trackCellDrag(view, container, point)
    return
  }
  // Showing the source now would pull the table from under a drag.
  trackCellDrag(view, container, point, () => {
    const now = tableOfWidget(view, container)
    if (!now) return
    const rows = tableModel(view.state, now).rows
    // DOM rows are header-first, same as `model.rows` (delimiter row unrendered).
    const row = rows[Math.min(point.row, rows.length - 1)]
    const span = row?.cells[Math.min(point.col, (row?.cells.length ?? 0) - 1)]
    if (!span) return
    view.dispatch({
      selection: EditorSelection.cursor(span.content.from),
      effects: setCellRange.of(null),
      scrollIntoView: true,
      userEvent: 'select',
    })
    view.focus()
  })
}

/** Append a short row's missing cells up to column `col`; the cursor lands in `col`. */
function fillPaddingCells(view: EditorView, row: TableRowSpan, col: number): void {
  const pad = padRowSplice(view.state, row, col + 1)
  if (!pad) return
  view.dispatch({
    changes: { from: pad.from, insert: pad.insert },
    selection: EditorSelection.cursor(pad.from + pad.contents[col - row.cells.length]!),
    scrollIntoView: true,
    userEvent: 'input',
  })
}

/**
 * Append a blank row or column to the widget's table, through the same
 * splices as `table.row.insert-below` / `table.col.insert-right` on the last
 * row or column. The cursor lands in the first new cell; in cell editing the
 * cell editor opens there.
 */
function appendToTable(view: EditorView, wrap: HTMLElement, what: 'row' | 'column'): void {
  if (!stateEditable(view.state)) return
  const cellMode = cellEditingOn(view.state)
  if (cellMode) closeCellEditor(view)
  const table = tableOfWidget(view, wrap)
  if (!table) return
  const { state } = view
  const model = tableModel(state, table)
  const dispatch = (tr: ReturnType<typeof state.update>) => view.dispatch(tr)
  if (what === 'row') {
    insertBlankRow(state, dispatch, model, model.rows.length - 1, 'below', 0)
  } else {
    const header = model.rows[0]
    if (!header) return
    editColumns(state, dispatch, model, columnInsert(state, model, model.columns), header.from)
  }
  if (!cellMode || !openCellEditorAtHead(view)) view.focus()
}

/** A hover bar along one table edge that appends a row or column on click. */
function addControl(view: EditorView, wrap: HTMLElement, what: 'row' | 'column'): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `cm-table-add cm-table-add-${what}`
  button.textContent = '+'
  const label = what === 'row' ? 'Add row' : 'Add column'
  button.title = label
  button.setAttribute('aria-label', label)
  button.tabIndex = -1
  // Keep focus (and an open cell editor) where it is.
  button.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    appendToTable(view, wrap, what)
  })
  return button
}

/** A finding marker on a rendered row (header first). */
export interface RowFindingMark extends FindingMark {
  row: number
}

/**
 * The findings on `table`'s lines, by rendered row. A finding on the
 * delimiter line marks the header row.
 */
function rowFindingMarks(state: EditorState, table: SyntaxNode): RowFindingMark[] {
  let model: TableModel | null = null
  const marks = findingMarks(state, state.doc.lineAt(table.from).from, table.to, (lineFrom) => {
    model ??= tableModel(state, table)
    // The line end: inside a container a row starts after the line's prefix.
    return rowIndexAt(model, state.doc.lineAt(lineFrom).to)
  })
  return [...marks].map(([row, mark]) => ({ row, ...mark })).sort((a, b) => a.row - b.row)
}

const FINDING_CLASS = /^cm-note-finding/

/** Set each row's finding marker from `marks`, clearing the rest. */
function applyRowFindingMarks(wrap: HTMLElement, marks: readonly RowFindingMark[]): void {
  const rows = wrap.querySelectorAll('tr')
  for (const tr of rows) {
    // Copied: removing a class mutates the live list.
    // oxlint-disable-next-line unicorn/no-useless-spread
    for (const name of [...tr.classList]) if (FINDING_CLASS.test(name)) tr.classList.remove(name)
    tr.removeAttribute('title')
  }
  for (const mark of marks) {
    const tr = rows[mark.row]
    if (!tr) continue
    tr.classList.add(...mark.cls.split(' '))
    tr.setAttribute('title', mark.title)
  }
}

/** The rendered table replacing an inactive `Table` node in live mode. */
export class TableWidget extends WidgetType {
  /** `controls`: show the add-row/column hover bars (off when read-only or `tableControls: false`). */
  constructor(
    readonly source: string,
    readonly controls = false,
    /** Render `$…$` in cells with KaTeX (the math plugin is enabled). */
    readonly math = false,
    /** `data:`/`blob:` image sources the renderer strips, in order. */
    readonly images: readonly string[] = [],
    /** Save findings on the table's lines, drawn on their rows. */
    readonly findings: readonly RowFindingMark[] = [],
  ) {
    super()
  }

  override eq(other: TableWidget): boolean {
    return (
      other.source === this.source &&
      other.controls === this.controls &&
      other.math === this.math &&
      other.images.length === this.images.length &&
      other.images.every((url, i) => url === this.images[i]) &&
      other.findings.length === this.findings.length &&
      other.findings.every(
        (mark, i) =>
          mark.row === this.findings[i]!.row &&
          mark.cls === this.findings[i]!.cls &&
          mark.title === this.findings[i]!.title,
      )
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    // `markdown-render`: every rule styling the renderer's markup (table
    // borders, callout chrome, list markers) is scoped to that root in
    // `@osdlc/markdown-render/theme.css`; without it the markup renders unstyled.
    wrap.className = 'cm-table-widget markdown-render'
    // renderToHtmlSync output is sanitized upstream.
    // Trimmed here, not in the renderer: the edge newlines are correct in an
    // HTML document, but as a widget's whole contents they become a
    // selectable text node beside the table.
    wrap.innerHTML = renderTableHtml(this.source, this.math).trim()
    hydrateTableCells(wrap, view.state, this.math, this.images)
    applyRowFindingMarks(wrap, this.findings)
    if (this.controls) {
      wrap.classList.add('cm-table-editable')
      wrap.append(addControl(view, wrap, 'column'), addControl(view, wrap, 'row'))
    }
    wrap.addEventListener('mousedown', (event) => handleCellClick(view, wrap, event))
    return wrap
  }

  /** Keeps the DOM, and the cell editor in it, when that cell editor is open. */
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if ((dom.querySelector('.cm-table-add') !== null) !== this.controls) return false
    const kept = updateHostedTable(
      view,
      dom,
      () => renderTableHtml(this.source, this.math).trim(),
      (root) => hydrateTableCells(root, view.state, this.math, this.images),
    )
    if (kept) applyRowFindingMarks(dom, this.findings)
    return kept
  }

  override ignoreEvent(): boolean {
    return true
  }
}

// ── Command metadata ────────────────────────────────────────────────────────

/** Enabled gate for every structural command: cursor inside a `Table`. */
function inTable(state: EditorState): boolean {
  return !state.readOnly && tableAtSelection(state) !== null
}

// `CommandGroup` has no 'table' member; `insert.table` rides 'insert' and the
// structural commands ride 'block'. The structural commands keep the default
// `'document'` scope, so they stay enabled while a cell editor is open.
const tableCommands: EditorCommand[] = [
  {
    id: 'insert.table',
    label: 'Insert table',
    icon: 'i-lucide-table',
    group: 'insert',
    scope: 'block',
    run: insertTable,
    slash: { keywords: ['table', 'grid'], detail: 'Header, delimiter, one row' },
  },
  {
    id: 'table.row.insert-above',
    label: 'Insert row above',
    icon: 'i-lucide-between-horizontal-start',
    group: 'block',
    run: insertRowAbove,
    isEnabled: inTable,
    slash: { keywords: ['table', 'row', 'above'], detail: 'Blank row above the cursor' },
  },
  {
    id: 'table.row.insert-below',
    label: 'Insert row below',
    icon: 'i-lucide-between-horizontal-end',
    keybinding: 'mod+enter',
    group: 'block',
    run: insertRowBelow,
    isEnabled: inTable,
    slash: { keywords: ['table', 'row', 'below'], detail: 'Blank row below the cursor' },
  },
  {
    id: 'table.col.insert-left',
    label: 'Insert column left',
    icon: 'i-lucide-between-vertical-start',
    group: 'block',
    run: insertColumnLeft,
    isEnabled: inTable,
    slash: { keywords: ['table', 'column', 'left'], detail: 'Blank column left of the cursor' },
  },
  {
    id: 'table.col.insert-right',
    label: 'Insert column right',
    icon: 'i-lucide-between-vertical-end',
    group: 'block',
    run: insertColumnRight,
    isEnabled: inTable,
    slash: { keywords: ['table', 'column', 'right'], detail: 'Blank column right of the cursor' },
  },
  {
    id: 'table.row.delete',
    label: 'Delete row',
    icon: 'i-lucide-grid-2x2-x',
    group: 'block',
    run: deleteRow,
    isEnabled: inTable,
    slash: { keywords: ['table', 'row', 'delete', 'remove'], detail: 'Delete the cursor row' },
  },
  {
    id: 'table.col.delete',
    label: 'Delete column',
    icon: 'i-lucide-trash-2',
    group: 'block',
    run: deleteColumn,
    isEnabled: inTable,
    slash: {
      keywords: ['table', 'column', 'delete', 'remove'],
      detail: 'Delete the cursor column',
    },
  },
  {
    id: 'table.align.left',
    label: 'Align column left',
    icon: 'i-lucide-align-left',
    group: 'block',
    run: alignColumnLeft,
    isEnabled: inTable,
    slash: { keywords: ['table', 'align', 'left'], detail: 'Left-align the cursor column' },
  },
  {
    id: 'table.align.center',
    label: 'Align column center',
    icon: 'i-lucide-align-center',
    group: 'block',
    run: alignColumnCenter,
    isEnabled: inTable,
    slash: { keywords: ['table', 'align', 'center'], detail: 'Center the cursor column' },
  },
  {
    id: 'table.align.right',
    label: 'Align column right',
    icon: 'i-lucide-align-right',
    group: 'block',
    run: alignColumnRight,
    isEnabled: inTable,
    slash: { keywords: ['table', 'align', 'right'], detail: 'Right-align the cursor column' },
  },
]

// ── Separator line under a rendered table ───────────────────────────────────

const TEXT_INPUT_EVENTS = ['input.type', 'input.paste', 'input.complete', 'input.drop']

/**
 * GFM ends a table only at a blank line or another block start, so a pipe-less
 * text line directly under the last row is itself a row. The cursor lands on
 * the blank separator line under a table (click below, Escape, arrow out), and
 * text typed there would consume the separator and join the table. This filter
 * adds a line break at the start of that blank (or whitespace-only) line when
 * text is inserted on it, so a blank line still separates the table from the
 * new paragraph. When a line of text follows, a line break goes at the end of
 * the line too, so it does not join that paragraph.
 *
 * A transaction filter rather than an `inputHandler`: it sees every insert
 * path (typing, paste, completion, drop) and runs headless. It rewrites only
 * the one insertion plus those breaks (swap writer), cursor after the text,
 * one history event. Text starting with a pipe is a deliberate new row and
 * passes through, as does IME composition. Skipped outside live mode and
 * while the table shows its source (a selection touching its lines in
 * `tableEditing: 'source'`).
 */
export const tableSeparatorFilter = EditorState.transactionFilter.of((tr) => {
  const event = tr.annotation(Transaction.userEvent)
  if (!tr.docChanged || !event || !TEXT_INPUT_EVENTS.some((e) => event.startsWith(e))) return tr
  // IME text is provisional until the composition ends; rewriting it would
  // break the composition. Composed text on that line is left alone.
  if (event.startsWith('input.type.compose')) return tr
  const { startState } = tr
  if (getMode(startState) !== 'live') return tr
  let at = -1
  // Kept as `Text`: a string would be re-split on the document's separator,
  // so a CRLF document would get a literal '\n' inside one line.
  let text = Text.empty
  let single = true
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (at >= 0 || fromA !== toA) single = false
    at = fromA
    text = inserted
  })
  // Whitespace keeps the line blank, so it passes through.
  if (!single || at < 0 || /^[ \t]*(\||\r|\n|$)/.test(text.toString())) return tr
  const line = startState.doc.lineAt(at)
  // A whitespace-only line is blank to GFM too.
  if (line.text.trim() !== '' || line.number === 1) return tr
  const above = startState.doc.line(line.number - 1)
  const table = tableEndingAt(startState, above.to)
  if (!table) return tr
  if (!cellEditingOn(startState)) {
    const active = activeLines(startState)
    const first = startState.doc.lineAt(table.from).number
    for (let n = first; n <= above.number; n++) if (active.has(n)) return tr
  }
  const br = startState.lineBreak
  const below = line.number < startState.doc.lines ? startState.doc.line(line.number + 1) : null
  // The break goes at the line start, so whitespace typed first stays with the text.
  const changes: ChangeSpec[] = [
    { from: line.from, insert: br },
    { from: at, insert: text },
  ]
  if (below && below.text.trim() !== '') changes.push({ from: line.to, insert: br })
  return {
    changes,
    selection: EditorSelection.cursor(at + insertedLength(startState, br) + text.length),
    annotations: Transaction.userEvent.of(event),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
  }
})

/** The `Table` node whose last character is at `pos`, if any. */
function tableEndingAt(state: EditorState, pos: number): SyntaxNode | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === 'Table') return n.to === pos ? n : null
  }
  return null
}

/**
 * An active table stays rendered while a cell range is set, and with cell
 * editing unless the head reached it outside a cell editor.
 */
function keepRendered(state: EditorState): boolean {
  return cellRangeActive(state) || (cellEditingOn(state) && !tableSourceShown(state))
}

export const tablesPlugin = defineEditorPlugin({
  id: 'core.tables',
  inline: {
    Table: (ref, cx) => {
      // Selected table in live mode: source stays visible with table chrome
      // (`tableEditing: 'source'`, or a selection that reached it outside a cell).
      // Descend either way so cell contents keep their inline marks.
      if (cx.mode !== 'live' || !cx.active || keepRendered(cx.state)) return
      const first = cx.state.doc.lineAt(ref.from)
      const last = cx.state.doc.lineAt(ref.to)
      for (let n = first.number; n <= last.number; n++) {
        cx.line(cx.state.doc.line(n).from, 'cm-table-line')
      }
    },
  },
  commands: tableCommands,
  extensions: [
    // The cell-navigation keymap rides `extensions` at high CodeMirror
    // precedence (not plugin-level `prec`, which would reorder the whole
    // plugin in the compiled set): Tab/Enter must outrank completion and the
    // structural defaults, and every binding declines outside a table.
    Prec.high(
      keymap.of([
        { key: 'Tab', run: tableTabNext },
        { key: 'Shift-Tab', run: tableTabPrev },
        { key: 'Enter', run: tableEnterRow },
        { key: 'Mod-Enter', run: insertRowBelow },
      ]),
    ),
    tableSeparatorFilter,
    tablePadding,
    blockReplace({
      name: 'Table',
      // Rendering still happens in toDOM.
      build: (ref, state) =>
        new TableWidget(
          tableSource(state, ref.node),
          !state.readOnly && getOptions(state).tableControls !== false,
          mathEnabled(state),
          tableImageUrls(state, ref.node),
          rowFindingMarks(state, ref.node),
        ),
      keepWhenActive: keepRendered,
    }),
    tableCellEditing({
      next: tableTabNext,
      prev: tableTabPrev,
      down: tableEnterRow,
      insertBelow: insertRowBelow,
    }),
    tableCellSelection(),
  ],
})
