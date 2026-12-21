/**
 * In-cell table editing (`tableEditing: 'cell'`). Clicking a
 * rendered cell mounts one nested EditorView in it. The outer document stays
 * the source of truth: each inner change is dispatched to the outer view as
 * a change inside the cell's text range, and outer changes to that range
 * (undo, another client) are pushed back into the inner editor.
 *
 * The cell's outer range is mapped through every outer change and then
 * checked against the Lezer tree; when no cell holds it any more, the cell
 * editor closes.
 *
 * A selection that reaches a table any other way (a vim motion, undo) opens
 * no cell editor; the table shows its source until the head leaves it.
 *
 * Keys pressed in the cell route by scope: the cell owns navigation
 * and text editing, runs inline commands itself, and forwards every other
 * outer binding to the outer view.
 */

import { completionKeymap } from '@codemirror/autocomplete'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import {
  Annotation,
  ChangeSet,
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  Prec,
  type StateCommand,
  StateEffect,
  StateField,
  Transaction,
} from '@codemirror/state'
import { type Command, EditorView, type KeyBinding, keymap, ViewPlugin } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { type CodeMirrorV, getCM, Vim } from '@replit/codemirror-vim'
import { DEFAULT_TAG_DIALECT } from '@osdlc/markdown-tags'
import { editorDefaultKeymap, keymapFromCommands } from '../keys.ts'
import { livePreviewPlugin } from '../decorations.ts'
import { markdownSyntaxFor } from '../markdown-extension.ts'
import { getOptions } from '../options.ts'
import { pluginsFacet } from '../plugin.ts'
import { getMode, modeFacet, optionsFacet } from '../state.ts'
import { markdownEditorTheme } from '../theme.ts'
import { insertedLength } from '../commands.ts'
import { enclosing } from '../tree.ts'
import {
  type CellText,
  cellTextFromSource,
  endsWithEscape,
  escapeCellInsert,
  literalPipeFixes,
  sourceOffset,
  textOffset,
} from '@osdlc/gfm-table'
import { cellChangesToSource } from './table-cell-text.ts'
import {
  type TableCellSpan,
  type TableModel,
  hydrateTableCells,
  mathEnabled,
  renderTableHtml,
  tableImageUrls,
  tableModel,
  tableSource,
} from './table-model.ts'
import {
  type CellPoint,
  cellRangeActive,
  cellRangeSpec,
  setCellRange,
  tableCellEdit,
  tableWidth,
} from './table-range.ts'
import { clipboardText, gridFromClipboard, markdownOf, pasteRect } from './table-clipboard.ts'
import { openingPipeFor } from './table-splices.ts'
import { cellWritesSpec, planCellWrites } from './table-writes.ts'

/**
 * How an active table is edited: as source lines, or cell by cell in the widget.
 *
 * @experimental
 */
export type TableEditing = 'source' | 'cell'

/** True when tables stay rendered and edit cell by cell. */
export function cellEditingOn(state: EditorState): boolean {
  return getMode(state) === 'live' && getOptions(state).tableEditing !== 'source'
}

/** True when the state takes user edits: not read-only, and editable. */
export function stateEditable(state: EditorState): boolean {
  return !state.readOnly && state.facet(EditorView.editable)
}

/** The tables plugin's navigation commands, run on the outer view. */
export interface CellNavigation {
  next: StateCommand
  prev: StateCommand
  down: StateCommand
  insertBelow: StateCommand
}

const navigationFacet = Facet.define<CellNavigation, CellNavigation | null>({
  combine: (values) => values[0] ?? null,
})

/** Marks inner transactions that only mirror the outer document. */
const fromOuter = Annotation.define<boolean>()

export { tableCellEdit } from './table-range.ts'

interface CellSession {
  inner: EditorView
  /** The table widget's root element. */
  wrap: HTMLElement
  /** The `td`/`th` hosting the inner editor. */
  cell: HTMLElement
  /** Outer range of the cell text the inner editor holds. */
  from: number
  to: number
  /**
   * The session's own edit while it is dispatched: its changes and the cell
   * range after them. The range is set, not mapped, because a pad space
   * after the cell text would otherwise map into it.
   */
  pending: { changes: ChangeSet; from: number; to: number } | null
}

const sessions = new WeakMap<EditorView, CellSession>()

const setCellOpen = StateEffect.define<boolean>()

/**
 * Mirrors "a cell editor is open" into the outer state, so pure state reads
 * (`commandStates`) can see it.
 */
const cellOpenField = StateField.define<boolean>({
  create: () => false,
  update(open, tr) {
    for (const effect of tr.effects) if (effect.is(setCellOpen)) open = effect.value
    return open
  },
})

/** True while a cell editor is open on this state's view. */
export function cellEditorOpen(state: EditorState): boolean {
  return state.field(cellOpenField, false) ?? false
}

const setSourceShown = StateEffect.define<boolean>()

/**
 * True while the table on the head's line shows its source. Set when the
 * selection lands in a table by any route but the cell editor (a vim motion,
 * undo, Tab from the outer view); cleared when the head leaves that table's
 * lines or a cell editor opens.
 */
const sourceShownField = StateField.define<boolean>({
  create: () => false,
  update(shown, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSourceShown)) shown = effect.value
      else if (effect.is(setCellOpen) && effect.value) shown = false
    }
    if (shown && (tr.selection || tr.docChanged) && !headLineTable(tr.state)) shown = false
    return shown
  },
})

/** True while a table in cell editing shows its source instead of its widget. */
export function tableSourceShown(state: EditorState): boolean {
  return state.field(sourceShownField, false) ?? false
}

/** The `Table` on the main selection head's line. */
function headLineTable(state: EditorState): SyntaxNode | null {
  // Inside a container the node starts after the line's prefix; the line's
  // end is inside it either way.
  const { to } = state.doc.lineAt(state.selection.main.head)
  return enclosing(state, to, to, 'Table')
}

/**
 * True when the head sits on a rendered table's line with no cell editor and
 * no cell range: keys would edit source the widget hides.
 */
function needsSource(view: EditorView): boolean {
  const { state } = view
  return (
    !sessions.has(view) &&
    cellEditingOn(state) &&
    stateEditable(state) &&
    !cellEditorOpen(state) &&
    !tableSourceShown(state) &&
    !cellRangeActive(state) &&
    headLineTable(state) !== null
  )
}

/**
 * Show the source of the table holding the head. Deferred by the caller, so
 * a flow that closes one cell editor and opens another settles first.
 */
function showSource(view: EditorView): void {
  if (!needsSource(view)) return
  view.dispatch({ selection: view.state.selection, effects: setSourceShown.of(true) })
}

/**
 * Clear the open flag. The unchanged selection rides along so selection
 * listeners (command states, anchors) refresh.
 */
function clearOpenFlag(view: EditorView): void {
  if (sessions.has(view) || !cellEditorOpen(view.state)) return
  view.dispatch({ selection: view.state.selection, effects: setCellOpen.of(false) })
}

// ── Tree lookups ────────────────────────────────────────────────────────────

interface CellLocation {
  table: SyntaxNode
  model: TableModel
  row: number
  col: number
  span: TableCellSpan
}

/** The table cell whose region (between its pipes) contains `[from, to]`. */
function locateCell(state: EditorState, from: number, to: number): CellLocation | null {
  const table = enclosing(state, from, to, 'Table')
  if (!table) return null
  const model = tableModel(state, table)
  for (let row = 0; row < model.rows.length; row++) {
    const cells = model.rows[row]!.cells
    for (let col = 0; col < cells.length; col++) {
      const span = cells[col]!
      if (span.from <= from && to <= span.to) return { table, model, row, col, span }
    }
  }
  return null
}

/** The `Table` node a widget element renders. */
export function tableOfWidget(view: EditorView, wrap: HTMLElement): SyntaxNode | null {
  // `posAtDOM` is the start of the first table line, which inside a container
  // sits before the `Table` node; that line's end is inside it.
  const lineEnd = view.state.doc.lineAt(view.posAtDOM(wrap)).to
  return enclosing(view.state, lineEnd, lineEnd, 'Table')
}

/** The rendered widget for `table`, if it is in the DOM. */
export function widgetOfTable(view: EditorView, table: SyntaxNode): HTMLElement | null {
  const lineFrom = view.state.doc.lineAt(table.from).from
  for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>('.cm-table-widget')) {
    if (view.posAtDOM(wrap) === lineFrom) return wrap
  }
  return null
}

/** The rendered `td`/`th` at a row (header first) and column. */
export function domCell(wrap: HTMLElement, row: number, col: number): HTMLElement | null {
  const tr = wrap.querySelectorAll('tr')[row]
  const cell = tr?.children[col]
  return cell instanceof HTMLElement ? cell : null
}

// ── Widget DOM ──────────────────────────────────────────────────────────────

/**
 * Update a rendered table in place from fresh HTML, leaving `skip` (the cell
 * hosting the editor) untouched apart from its alignment. Returns false when
 * the row or cell structure differs, so the caller must rebuild.
 */
function patchTable(
  wrap: HTMLElement,
  html: string,
  skip: HTMLElement | null,
  hydrate: (root: HTMLElement) => void,
): boolean {
  const fresh = document.createElement('div')
  fresh.innerHTML = html
  // Hydrated first so a settled expression compares equal to the live cell.
  hydrate(fresh)
  const oldRows = wrap.querySelectorAll('tr')
  const newRows = fresh.querySelectorAll('tr')
  if (oldRows.length !== newRows.length) return false
  for (let r = 0; r < oldRows.length; r++) {
    if (oldRows[r]!.children.length !== newRows[r]!.children.length) return false
  }
  for (let r = 0; r < oldRows.length; r++) {
    const oldCells = oldRows[r]!.children
    const newCells = newRows[r]!.children
    for (let c = 0; c < oldCells.length; c++) {
      const oldCell = oldCells[c]!
      const newCell = newCells[c]!
      for (const name of ['style', 'align']) {
        const value = newCell.getAttribute(name)
        if (value === null) oldCell.removeAttribute(name)
        else oldCell.setAttribute(name, value)
      }
      if (oldCell !== skip && oldCell.innerHTML !== newCell.innerHTML) {
        // Move the nodes, not their HTML: a pending math span must stay the
        // element its render later fills in.
        oldCell.replaceChildren(...newCell.childNodes)
      }
    }
  }
  return true
}

/**
 * `TableWidget.updateDOM` for a widget hosting the cell editor: patch every
 * other cell so the editor survives the doc change. False otherwise.
 *
 * The cell editor's own keystroke changes only the cell it hosts, so no
 * other cell needs rendering: the table is left as it is, with no render at
 * all, while its shape still matches the tree. Anything else renders the
 * whole table (`html`) and patches the cells that differ.
 */
export function updateHostedTable(
  view: EditorView,
  wrap: HTMLElement,
  html: () => string,
  hydrate: (root: HTMLElement) => void,
): boolean {
  const session = sessions.get(view)
  if (!session || session.wrap !== wrap) return false
  if (ownEditOnly(view, session)) return true
  return patchTable(wrap, html(), session.cell, hydrate)
}

/**
 * True while the session's own edit is being applied and the table it lands
 * in still has the rendered shape, with the hosting cell at its place.
 */
function ownEditOnly(view: EditorView, session: CellSession): boolean {
  const own = session.pending
  if (!own || view.state.doc.length !== own.changes.newLength) return false
  const location = locateCell(view.state, own.from, own.to)
  if (!location || domCell(session.wrap, location.row, location.col) !== session.cell) {
    return false
  }
  const rows = session.wrap.querySelectorAll('tr')
  return (
    rows.length === location.model.rows.length &&
    rows[0]?.children.length === location.model.columns
  )
}

// ── Opening and closing ─────────────────────────────────────────────────────

/** Close the cell editor, if any, and restore its cell's rendered HTML. */
export function closeCellEditor(view: EditorView): void {
  detach(view)
  clearOpenFlag(view)
}

/** {@link closeCellEditor} without the outer dispatch, for use inside an update. */
function detach(view: EditorView): void {
  const session = sessions.get(view)
  if (!session) return
  sessions.delete(view)
  session.inner.destroy()
  session.cell.classList.remove('cm-table-cell-editing')
  repaint(view, session.wrap, null)
}

/** Patch a rendered table from the current document, leaving `skip` alone. */
function repaint(view: EditorView, wrap: HTMLElement, skip: HTMLElement | null): void {
  const table = wrap.isConnected ? tableOfWidget(view, wrap) : null
  if (!table) return
  const math = mathEnabled(view.state)
  patchTable(wrap, renderTableHtml(tableSource(view.state, table), math).trim(), skip, (root) =>
    hydrateTableCells(root, view.state, math, tableImageUrls(view.state, table)),
  )
}

/** Where the inner cursor starts: a text edge, or the position at screen coordinates. */
export type CellLanding = 'start' | 'end' | { x: number; y: number }

function mount(
  view: EditorView,
  wrap: HTMLElement,
  cell: HTMLElement,
  location: CellLocation,
  landing: CellLanding = 'end',
): void {
  const { from, to } = location.span.content
  const text = cellTextFromSource(view.state.sliceDoc(from, to)).text
  cell.replaceChildren()
  cell.classList.add('cm-table-cell-editing')
  const inner = new EditorView({
    parent: cell,
    state: EditorState.create({
      doc: text,
      selection: EditorSelection.cursor(landing === 'start' ? 0 : text.length),
      extensions: innerExtensions(view),
    }),
    dispatchTransactions: (trs, inner) => onInnerTransactions(view, inner, trs),
  })
  const session: CellSession = { inner, wrap, cell, from, to, pending: null }
  sessions.set(view, session)
  if (typeof landing === 'object') {
    const pos = inner.posAtCoords(landing)
    if (pos !== null) inner.dispatch({ selection: EditorSelection.cursor(pos) })
  }
  // The outer selection follows into the cell, so table commands and anchors
  // target it; the widget stays, since cell editing keeps it when active.
  view.dispatch({
    selection: sessionSelection(view, session),
    effects: [setCellOpen.of(true), setCellRange.of(null)],
    userEvent: 'select',
  })
  inner.focus()
}

/**
 * Open the cell editor on a rendered cell (`row` header-first). False when
 * the cell has no source (a short row's padding cell; clicks fill it first).
 */
export function openCellEditor(
  view: EditorView,
  wrap: HTMLElement,
  row: number,
  col: number,
  landing?: CellLanding,
): boolean {
  closeCellEditor(view)
  if (!stateEditable(view.state)) return false
  const table = tableOfWidget(view, wrap)
  if (!table) return false
  const model = tableModel(view.state, table)
  const span = model.rows[row]?.cells[col]
  const cell = domCell(wrap, row, col)
  if (!span || !cell) return false
  mount(view, wrap, cell, { table, model, row, col, span }, landing)
  return true
}

/** Open the cell editor on the cell holding the outer selection head. */
export function openCellEditorAtHead(view: EditorView): boolean {
  if (!stateEditable(view.state)) return false
  const head = view.state.selection.main.head
  const location = locateCell(view.state, head, head)
  if (!location) return false
  const wrap = widgetOfTable(view, location.table)
  const cell = wrap && domCell(wrap, location.row, location.col)
  if (!wrap || !cell) return false
  mount(view, wrap, cell, location)
  return true
}

/** The inner editor's main selection, in outer positions. */
function sessionSelection(view: EditorView, session: CellSession): EditorSelection {
  const cell = cellTextFromSource(view.state.sliceDoc(session.from, session.to))
  const { anchor, head } = session.inner.state.selection.main
  return EditorSelection.single(
    session.from + sourceOffset(cell, anchor),
    session.from + sourceOffset(cell, head),
  )
}

/**
 * The open cell editor and its position for outer position `pos`; null when
 * no cell editor is open or `pos` is outside its cell.
 */
export function cellEditorPos(
  view: EditorView,
  pos: number,
): { inner: EditorView; pos: number } | null {
  const session = sessions.get(view)
  if (!session || pos < session.from || pos > session.to) return null
  const cell = cellTextFromSource(view.state.sliceDoc(session.from, session.to))
  return { inner: session.inner, pos: textOffset(cell, pos - session.from) }
}

/** The open cell editor's table and cell, or null when none is open. */
export function openCellPoint(view: EditorView): { table: SyntaxNode; point: CellPoint } | null {
  const session = sessions.get(view)
  const location = session && locateCell(view.state, session.from, session.to)
  return location
    ? { table: location.table, point: { row: location.row, col: location.col } }
    : null
}

/**
 * Close any cell editor and select a cell range of `table`. The
 * outer view takes focus.
 */
export function selectCellRange(
  view: EditorView,
  table: SyntaxNode,
  anchor: CellPoint,
  head: CellPoint,
): void {
  // Closing dispatches, but never edits, so `table` stays valid.
  closeCellEditor(view)
  view.dispatch(cellRangeSpec(view.state, table, anchor, head))
  if (!view.hasFocus) view.focus()
}

// ── Inner → outer ───────────────────────────────────────────────────────────

function onInnerTransactions(
  outer: EditorView,
  inner: EditorView,
  trs: readonly Transaction[],
): void {
  for (const tr of trs) {
    const session = sessions.get(outer)
    if (!session || session.inner !== inner || tr.annotation(fromOuter)) {
      inner.update([tr])
      continue
    }
    if (!tr.docChanged) {
      inner.update([tr])
      if (tr.selection) {
        outer.dispatch({ selection: sessionSelection(outer, session), userEvent: 'select' })
      }
      continue
    }
    // A read-only outer document takes no cell edits.
    if (!stateEditable(outer.state)) continue
    const location = locateCell(outer.state, session.from, session.to)
    const cell = cellTextFromSource(outer.state.sliceDoc(session.from, session.to))
    inner.update([tr])
    const changes =
      cell.text === tr.startState.doc.toString()
        ? cellChangesToSource(tr.changes, cell, session.from)
        : // Out of step (should not happen): rewrite the cell text whole.
          [{ from: session.from, to: session.to, insert: escapeCellInsert(tr.newDoc.toString()) }]
    let set = outer.state.changes(changes)
    let from = set.mapPos(session.from, -1)
    let to = set.mapPos(session.to, 1)
    const doc = set.apply(outer.state.doc)
    const source = doc.sliceString(from, to)
    // A trailing backslash right before the closing pipe would escape it and
    // merge the cells: a pad space goes between them, outside the cell text.
    if (endsWithEscape(source) && doc.sliceString(to, to + 1) === '|') {
      set = set.compose(ChangeSet.of({ from: to, insert: ' ' }, doc.length))
    }
    // Emptying the first cell of a row with no opening pipe would merge the
    // row's cells leftward: the row gets the pipe, before the cell text.
    const row = location?.model.rows[location.row]
    const pipe = row && openingPipeFor(row, location.col, source)
    if (pipe) {
      const at = set.mapPos(pipe.from, -1)
      set = set.compose(ChangeSet.of({ from: at, insert: pipe.insert }, set.newLength))
      if (at <= from) from++
      if (at <= to) to++
    }
    const after = cellTextFromSource(source)
    const { anchor, head } = tr.newSelection.main
    session.pending = { changes: set, from, to }
    try {
      outer.dispatch({
        changes: set,
        selection: EditorSelection.single(
          from + sourceOffset(after, anchor),
          from + sourceOffset(after, head),
        ),
        userEvent: tr.annotation(Transaction.userEvent) ?? 'input',
        annotations: tableCellEdit.of(true),
      })
    } finally {
      session.pending = null
    }
  }
}

// ── Outer → inner ───────────────────────────────────────────────────────────

/** Replace the inner text with `cell.text`, one minimal change. */
function pushIntoInner(session: CellSession, cell: CellText, outerHead: number): void {
  const { inner } = session
  const current = inner.state.doc.toString()
  const next = cell.text
  let start = 0
  while (start < current.length && start < next.length && current[start] === next[start]) start++
  let endCur = current.length
  let endNext = next.length
  while (endCur > start && endNext > start && current[endCur - 1] === next[endNext - 1]) {
    endCur--
    endNext--
  }
  const inRange = outerHead >= session.from && outerHead <= session.to
  inner.dispatch({
    changes: { from: start, to: endCur, insert: next.slice(start, endNext) },
    selection: inRange
      ? EditorSelection.cursor(textOffset(cell, outerHead - session.from))
      : undefined,
    annotations: fromOuter.of(true),
  })
}

/** Re-attach the inner editor after the widget was rebuilt. */
function remount(view: EditorView, session: CellSession, location: CellLocation): boolean {
  const wrap = widgetOfTable(view, location.table)
  const cell = wrap && domCell(wrap, location.row, location.col)
  if (!wrap || !cell) return false
  const hadFocus = session.inner.hasFocus || !session.inner.dom.isConnected
  cell.replaceChildren(session.inner.dom)
  cell.classList.add('cm-table-cell-editing')
  session.wrap = wrap
  session.cell = cell
  if (hadFocus) session.inner.focus()
  return true
}

/**
 * Close from an update listener or a focus handler, where the outer view may
 * be mid-update: the open flag clears once the update is over.
 */
function closeInUpdate(view: EditorView): void {
  detach(view)
  queueMicrotask(() => clearOpenFlag(view))
}

const syncListener = EditorView.updateListener.of((update) => {
  const { view } = update
  const session = sessions.get(view)
  if (!session) {
    if ((update.selectionSet || update.docChanged) && needsSource(view)) {
      queueMicrotask(() => showSource(view))
    }
    return
  }
  if (!cellEditingOn(update.state) || !stateEditable(update.state)) {
    closeInUpdate(view)
    return
  }
  if (update.docChanged) {
    const own = session.pending
    if (
      own &&
      update.transactions.length === 1 &&
      update.transactions[0]!.changes === own.changes
    ) {
      session.from = own.from
      session.to = own.to
    } else {
      session.from = update.changes.mapPos(session.from, -1)
      session.to = update.changes.mapPos(session.to, 1)
    }
  } else if (session.inner.dom.isConnected) {
    // Nothing moved and the editor is still in the page.
    return
  }
  let location = locateCell(update.state, session.from, session.to)
  if (!location) {
    // The range now spans a pipe (an edit at its edge): fall back to the
    // cell holding its start, at that cell's trimmed text.
    location = locateCell(update.state, session.from, session.from)
    if (location) {
      session.from = location.span.content.from
      session.to = location.span.content.to
    }
  }
  if (!location) {
    closeInUpdate(view)
    return
  }
  // A rebuilt widget (an option or plugin change, with or without an edit)
  // left the editor's DOM behind: move it into the new widget.
  if (!session.inner.dom.isConnected && !remount(view, session, location)) {
    closeInUpdate(view)
    return
  }
  if (!update.docChanged) return
  // A same-shape change (a row deleted above, one added below) moved the
  // cell to another row while the widget kept its DOM: follow it, and
  // render the cell the editor left.
  if (domCell(session.wrap, location.row, location.col) !== session.cell) {
    session.cell.classList.remove('cm-table-cell-editing')
    if (!remount(view, session, location)) {
      closeInUpdate(view)
      return
    }
    repaint(view, session.wrap, session.cell)
  }
  const cell = cellTextFromSource(update.state.sliceDoc(session.from, session.to))
  if (cell.text !== session.inner.state.doc.toString()) {
    pushIntoInner(session, cell, update.state.selection.main.head)
  }
})

// ── Inner editor ────────────────────────────────────────────────────────────

/** Leave the cell, run an outer table command from it, and open the cell it lands in. */
function navigate(outer: EditorView, pick: (nav: CellNavigation) => StateCommand): boolean {
  const session = sessions.get(outer)
  const nav = outer.state.facet(navigationFacet)
  if (!session || !nav) return false
  const head = sessionSelection(outer, session).main.head
  closeCellEditor(outer)
  outer.dispatch({ selection: EditorSelection.cursor(head), userEvent: 'select' })
  pick(nav)(outer)
  if (!openCellEditorAtHead(outer)) outer.focus()
  return true
}

/**
 * Leave the cell editor and the table. Going `'below'`, the outer cursor goes
 * to the start of the line after the table; going `'above'`, to the end of
 * the line before it. Either way typing is visible. A table at that end of
 * the document gets a line break to land on. Text typed on the blank line
 * below is kept apart from the table by `tableSeparatorFilter`.
 */
function leaveTable(outer: EditorView, side: 'above' | 'below'): boolean {
  const session = sessions.get(outer)
  if (!session) return false
  const table = enclosing(outer.state, session.from, session.to, 'Table')
  closeCellEditor(outer)
  leaveTableAt(outer, table?.from ?? session.from, table?.to ?? session.to, side)
  return true
}

/** {@link leaveTable} for the table spanning `from`–`to`, with no cell editor open. */
export function leaveTableAt(
  outer: EditorView,
  from: number,
  to: number,
  side: 'above' | 'below',
): void {
  const { state } = outer
  if (side === 'below') {
    const last = state.doc.lineAt(to)
    if (last.number < state.doc.lines) {
      land(outer, state.doc.line(last.number + 1).from)
    } else if (!stateEditable(state)) {
      land(outer, last.to)
    } else {
      outer.dispatch({
        changes: { from: last.to, insert: state.lineBreak },
        selection: EditorSelection.cursor(last.to + insertedLength(state, state.lineBreak)),
        scrollIntoView: true,
        userEvent: 'input',
      })
    }
  } else {
    const first = state.doc.lineAt(from)
    if (first.number > 1) {
      land(outer, state.doc.line(first.number - 1).to)
    } else if (!stateEditable(state)) {
      land(outer, first.from)
    } else {
      outer.dispatch({
        changes: { from: first.from, insert: state.lineBreak },
        selection: EditorSelection.cursor(first.from),
        scrollIntoView: true,
        userEvent: 'input',
      })
    }
  }
  outer.focus()
  exitVimInsert(outer)
}

function land(outer: EditorView, pos: number): void {
  outer.dispatch({
    selection: EditorSelection.cursor(pos),
    scrollIntoView: true,
    userEvent: 'select',
  })
}

/** A cell is always in insert mode; the outer view resumes in vim normal mode. */
function exitVimInsert(outer: EditorView): void {
  const cm = getCM(outer)
  // Narrowed: `state.vim` is set, which is all `CodeMirrorV` adds.
  if (cm?.state.vim?.insertMode) Vim.exitInsertMode(cm as CodeMirrorV, true)
}

type Arrow = 'left' | 'right' | 'up' | 'down'

/**
 * True when the cursor sits on the first (`'up'`) or last (`'down'`) visual
 * line of the wrapped cell text. Without layout, the cell is one line.
 */
function onEdgeLine(inner: EditorView, head: number, dir: 'up' | 'down'): boolean {
  try {
    const at = inner.coordsAtPos(head)
    const edge = inner.coordsAtPos(dir === 'up' ? 0 : inner.state.doc.length)
    if (!at || !edge) return true
    return dir === 'up' ? at.top <= edge.top + 1 : at.bottom >= edge.bottom - 1
  } catch {
    return true
  }
}

/** Where the cursor lands moving vertically into `target`: same x, cell's middle. */
function verticalLanding(inner: EditorView, head: number, target: HTMLElement | null): CellLanding {
  try {
    const at = inner.coordsAtPos(head)
    const box = target?.getBoundingClientRect()
    if (!at || !box || box.height === 0) return 'end'
    return { x: at.left, y: box.top + box.height / 2 }
  } catch {
    return 'end'
  }
}

/**
 * Arrow keys at a cell edge: Left/Right to the previous/next cell, Up/Down to
 * the same column one row over. Past the table's edge, leave the table.
 * Declines inside the text, so the cursor moves as usual.
 */
function arrow(outer: EditorView, dir: Arrow): boolean {
  const session = sessions.get(outer)
  if (!session) return false
  const { inner } = session
  const main = inner.state.selection.main
  if (!main.empty) return false
  if (dir === 'left' && main.head !== 0) return false
  if (dir === 'right' && main.head !== inner.state.doc.length) return false
  if ((dir === 'up' || dir === 'down') && !onEdgeLine(inner, main.head, dir)) return false
  const location = locateCell(outer.state, session.from, session.to)
  if (!location) return false
  const { rows } = location.model
  const { row, col } = location
  // Cells past the header's width are in the source but not rendered.
  const width = tableWidth(location.model)
  const shown = (r: number): number => Math.min(rows[r]!.cells.length, width)
  let target: [number, number] | null = null
  if (dir === 'left') {
    if (col > 0) target = [row, col - 1]
    else if (row > 0 && shown(row - 1) > 0) target = [row - 1, shown(row - 1) - 1]
  } else if (dir === 'right') {
    if (col < shown(row) - 1) target = [row, col + 1]
    else if (row < rows.length - 1 && rows[row + 1]!.cells.length > 0) target = [row + 1, 0]
  } else {
    const next = rows[dir === 'up' ? row - 1 : row + 1]
    if (next && next.cells.length > 0) {
      target = [dir === 'up' ? row - 1 : row + 1, Math.min(col, next.cells.length - 1)]
    }
  }
  if (!target) return leaveTable(outer, dir === 'left' || dir === 'up' ? 'above' : 'below')
  const [r, c] = target
  const landing: CellLanding =
    dir === 'left'
      ? 'end'
      : dir === 'right'
        ? 'start'
        : verticalLanding(inner, main.head, domCell(session.wrap, r, c))
  if (!openCellEditor(outer, session.wrap, r, c, landing)) outer.focus()
  return true
}

/**
 * Shift+Arrow at a cell edge: select a range from this cell to its
 * neighbour. Declines inside the text and at the table edge.
 */
function extendFromCell(outer: EditorView, dir: Arrow): boolean {
  const session = sessions.get(outer)
  if (!session) return false
  const { inner } = session
  const head = inner.state.selection.main.head
  if (dir === 'left' && head !== 0) return false
  if (dir === 'right' && head !== inner.state.doc.length) return false
  if ((dir === 'up' || dir === 'down') && !onEdgeLine(inner, head, dir)) return false
  const location = locateCell(outer.state, session.from, session.to)
  if (!location) return false
  const { row, col, model } = location
  const target = {
    row: row + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0),
    col: col + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0),
  }
  if (target.row < 0 || target.row >= model.rows.length) return false
  if (target.col < 0 || target.col >= tableWidth(model)) return false
  selectCellRange(outer, location.table, { row, col }, target)
  return true
}

/** Mod-A with the whole cell text selected: select every cell of the table. */
function selectTableFromCell(outer: EditorView): boolean {
  const session = sessions.get(outer)
  if (!session) return false
  const { from, to } = session.inner.state.selection.main
  if (from !== 0 || to !== session.inner.state.doc.length) return false
  const location = locateCell(outer.state, session.from, session.to)
  if (!location) return false
  const { model } = location
  selectCellRange(
    outer,
    location.table,
    { row: 0, col: 0 },
    { row: model.rows.length - 1, col: tableWidth(model) - 1 },
  )
  return true
}

/**
 * Paste of a tabular clipboard into the open cell: fill the cells from this
 * one, growing the table as needed, in one undo step; the pasted block
 * becomes the range. Any other paste stays a text paste into the cell.
 */
function pasteIntoCell(outer: EditorView, event: ClipboardEvent): boolean {
  const session = sessions.get(outer)
  if (!session || !stateEditable(outer.state)) return false
  const grid = gridFromClipboard(clipboardText(event.clipboardData), markdownOf(outer.state))
  if (!grid || (grid.length === 1 && grid[0]!.length === 1)) return false
  const location = locateCell(outer.state, session.from, session.to)
  if (!location) return false
  const { rect, value } = pasteRect(grid, location)
  const plan = planCellWrites(outer.state, location.table, rect, value)
  if (!plan) return false
  event.preventDefault()
  closeCellEditor(outer)
  outer.dispatch(cellWritesSpec(plan, 'input.paste'))
  outer.focus()
  return true
}

/**
 * Keep every typed pipe literal: one after an odd run of backslashes would
 * write `\\|`, an escaped backslash and a cell split. See {@link literalPipeFixes}.
 */
const literalPipes = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(fromOuter)) return tr
  const inserted: { from: number; to: number }[] = []
  tr.changes.iterChangedRanges((_fromA, _toA, from, to) => {
    if (to > from) inserted.push({ from, to })
  })
  const fixes = literalPipeFixes(tr.newDoc.toString(), inserted)
  if (fixes.length === 0) return tr
  const userEvent = tr.annotation(Transaction.userEvent)
  const event = userEvent ? { userEvent } : {}
  return [
    {
      changes: tr.changes,
      ...(tr.selection ? { selection: tr.selection } : {}),
      effects: tr.effects,
      scrollIntoView: tr.scrollIntoView,
      ...event,
    },
    { changes: fixes, sequential: true, ...event },
  ]
})

/** Keep the inner document one line: pasted or typed breaks become spaces. */
const singleLine = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.newDoc.lines === 1) return tr
  const changes: { from: number; to: number; insert: string }[] = []
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({ from: fromA, to: toA, insert: inserted.sliceString(0, inserted.length, ' ') })
  })
  // A one-character break becomes a one-character space, so positions hold.
  const userEvent = tr.annotation(Transaction.userEvent)
  return {
    changes,
    ...(tr.selection ? { selection: tr.selection } : {}),
    ...(userEvent ? { userEvent } : {}),
  }
})

/** Resets host `.cm-editor` sizing and chrome, which would otherwise reach the nested editor. */
const cellEditorTheme = EditorView.theme({
  // `.cm-editor` doubled up for specificity over a host's own `.cm-editor` rule.
  '&.cm-editor': {
    background: 'transparent',
    border: 'none',
    borderRadius: '0',
    minHeight: '0',
    maxHeight: 'none',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { padding: '0', minHeight: '1.2em' },
  '.cm-line': { padding: '0' },
})

// ── Key routing ─────────────────────────────────────────────────────────────

type Platform = 'mac' | 'win' | 'linux' | 'key'

/** The `KeyBinding` field CodeMirror reads on this platform, as its keymap does. */
function currentPlatform(): Platform {
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform
  if (/Mac|iPhone|iPad|iPod/.test(platform)) return 'mac'
  if (/Win/.test(platform)) return 'win'
  if (/Linux|X11/.test(platform)) return 'linux'
  return 'key'
}

/** A key name in one spelling per key: `Mod` resolved, modifiers ordered, letters lowercased. */
export function normalizeKey(name: string, platform: Platform): string {
  return name
    .split(/ (?!$)/)
    .map((stroke) => {
      const parts = stroke.split(/-(?!$)/)
      let key = parts.pop() ?? ''
      if (key === 'Space') key = ' '
      if (key.length === 1) key = key.toLowerCase()
      const mods = new Set<string>()
      for (const mod of parts) {
        if (/^(cmd|meta|m)$/i.test(mod)) mods.add('Meta')
        else if (/^a(lt)?$/i.test(mod)) mods.add('Alt')
        else if (/^(c|ctrl|control)$/i.test(mod)) mods.add('Ctrl')
        else if (/^s(hift)?$/i.test(mod)) mods.add('Shift')
        else if (/^mod$/i.test(mod)) mods.add(platform === 'mac' ? 'Meta' : 'Ctrl')
      }
      return [...['Alt', 'Ctrl', 'Meta', 'Shift'].filter((mod) => mods.has(mod)), key].join('-')
    })
    .join(' ')
}

/** Every normalized key `bindings` claim on `platform`, `shift` variants included. */
function boundKeys(bindings: readonly KeyBinding[], platform: Platform): Set<string> {
  const keys = new Set<string>()
  for (const binding of bindings) {
    const name = binding[platform] || binding.key
    if (!name) continue
    if (binding.run) keys.add(normalizeKey(name, platform))
    if (binding.shift) keys.add(normalizeKey(`Shift-${name}`, platform))
  }
  return keys
}

/**
 * The outer view's bindings, re-bound to run on the outer view: every
 * editor-scope key not in `owned`. Skips completion keys (no completion in a
 * cell), commands in `skip` (block commands), and keys pressed mid-composition.
 * `preventDefault` carries over; `stopPropagation` does not, so keydown keeps
 * bubbling to host chrome.
 */
export function forwardedKeymap(
  outer: EditorView,
  owned: ReadonlySet<string>,
  skip: ReadonlySet<Command>,
  platform: Platform = currentPlatform(),
): KeyBinding[] {
  const completion = new Set<KeyBinding>(completionKeymap)
  const forward = (command: Command | undefined): Command | undefined =>
    command && !skip.has(command) ? (inner) => !inner.composing && command(outer) : undefined
  const bindings: KeyBinding[] = []
  for (const binding of outer.state.facet(keymap).flat()) {
    const name = binding[platform] || binding.key
    if (!name || binding.any || completion.has(binding)) continue
    if (!(binding.scope ?? 'editor').split(' ').includes('editor')) continue
    const run = owned.has(normalizeKey(name, platform)) ? undefined : forward(binding.run)
    const shift = owned.has(normalizeKey(`Shift-${name}`, platform))
      ? undefined
      : forward(binding.shift)
    if (!run && !shift) continue
    bindings.push({
      key: name,
      ...(run ? { run } : {}),
      ...(shift ? { shift } : {}),
      ...(binding.preventDefault ? { preventDefault: true } : {}),
    })
  }
  return bindings
}

/**
 * The inner editor's keymap, in precedence order: cell navigation;
 * inline command chords, run on the inner view; text editing
 * (`editorDefaultKeymap`); then every other outer binding, forwarded.
 */
function innerKeymap(outer: EditorView): Extension {
  const platform = currentPlatform()
  const { commands } = outer.state.facet(pluginsFacet)
  const navigation: KeyBinding[] = [
    { key: 'Tab', run: () => navigate(outer, (nav) => nav.next) },
    { key: 'Shift-Tab', run: () => navigate(outer, (nav) => nav.prev) },
    { key: 'Enter', run: () => navigate(outer, (nav) => nav.down) },
    { key: 'Mod-Enter', run: () => navigate(outer, (nav) => nav.insertBelow) },
    { key: 'Escape', run: () => leaveTable(outer, 'below') },
    ...(['left', 'right', 'up', 'down'] as const).map((dir) => ({
      key: `Arrow${dir[0]!.toUpperCase()}${dir.slice(1)}`,
      run: () => arrow(outer, dir),
      shift: () => extendFromCell(outer, dir),
    })),
    { key: 'Mod-a', run: () => selectTableFromCell(outer) },
  ]
  const inline = keymapFromCommands(commands.filter((command) => command.scope === 'inline'))
  const owned = boundKeys([...navigation, ...inline, ...editorDefaultKeymap], platform)
  const block = new Set(
    commands.filter((command) => command.scope === 'block').map((command) => command.run),
  )
  return [
    Prec.highest(keymap.of(navigation)),
    keymap.of([
      ...inline,
      ...editorDefaultKeymap,
      ...forwardedKeymap(outer, owned, block, platform),
    ]),
  ]
}

/**
 * The inner editor: the markdown language with the Obsidian dialect and the
 * outer editor's inline live-preview pass. The single line always holds the
 * cursor, so hides and inline widgets stay off and only marks show. No
 * history: undo and redo are forwarded to the outer view.
 */
function innerExtensions(outer: EditorView): Extension {
  const compiled = outer.state.facet(pluginsFacet)
  const options = outer.state.facet(optionsFacet)
  return [
    options ? optionsFacet.of(options) : [],
    pluginsFacet.of(compiled),
    modeFacet.of('live'),
    markdown({
      base: markdownLanguage,
      extensions: [
        markdownSyntaxFor(options?.tagDialect ?? DEFAULT_TAG_DIALECT),
        ...compiled.syntax,
      ],
      addKeymap: false,
    }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    livePreviewPlugin,
    markdownEditorTheme,
    cellEditorTheme,
    EditorView.lineWrapping,
    singleLine,
    literalPipes,
    innerKeymap(outer),
    EditorView.domEventHandlers({ paste: (event) => pasteIntoCell(outer, event) }),
  ]
}

// ── Wiring ──────────────────────────────────────────────────────────────────

/** Closes the cell editor when the outer editor takes focus, and on destroy. */
const focusWatcher = ViewPlugin.fromClass(
  class {
    readonly #onFocus: () => void

    constructor(readonly view: EditorView) {
      this.#onFocus = () => closeInUpdate(view)
      view.contentDOM.addEventListener('focus', this.#onFocus)
    }

    destroy(): void {
      this.view.contentDOM.removeEventListener('focus', this.#onFocus)
      const session = sessions.get(this.view)
      if (session) {
        sessions.delete(this.view)
        session.inner.destroy()
      }
    }
  },
)

/** The outer-view half of cell editing; inert when `tableEditing` is `'source'`. */
export function tableCellEditing(navigation: CellNavigation): Extension {
  return [
    navigationFacet.of(navigation),
    cellOpenField,
    sourceShownField,
    syncListener,
    focusWatcher,
  ]
}

/**
 * The open cell editor's view, for tests and hosts. Null when none is open.
 *
 * @experimental
 */
export function activeCellEditor(view: EditorView): EditorView | null {
  return sessions.get(view)?.inner ?? null
}
