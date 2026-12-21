/**
 * Anchor context for overlay positioning: where the cursor sits, what
 * structure encloses it (link, table cell, block), and — with a live view —
 * the screen rects those ranges occupy. Toolbars and popovers position off
 * this instead of re-deriving structure themselves. While a table cell editor
 * is open, the outer selection mirrors the cell's, so the context reads it.
 *
 * Pure over `syntaxTree(state)` — the document is never
 * regex-parsed for structure.
 */

import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { cellEditorPos } from './plugins/table-cell-editor.ts'
import { blockAt, inCode, linkDestination, treeAdvanced } from './tree.ts'

/**
 * A screen-coordinate rectangle, as `coordsAtPos` reports it.
 *
 * @experimental
 */
export interface AnchorRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** Everything derivable from state alone. See {@link anchorContext}. */
export interface AnchorContext {
  cursor: { pos: number; line: number }
  /** Main selection when non-empty and not inside code; else null. */
  selection: { from: number; to: number } | null
  /** Innermost Wikilink / Embed / Link enclosing the cursor. */
  link: {
    kind: 'wikilink' | 'embed' | 'markdown'
    from: number
    to: number
    target: string
    alias?: string
  } | null
  /**
   * Lezer `Table` at the cursor: row/col are 0-based. `cell` is the TableCell
   * range, or for a blank cell (which has no TableCell) the span between its
   * pipes.
   */
  table: {
    from: number
    to: number
    row: number
    col: number
    cell: { from: number; to: number }
  } | null
  /** Outermost block node at the cursor position (`blockAt`). */
  block: { from: number; to: number; name: string } | null
}

/** {@link AnchorContext} plus the screen rects of each anchor range. */
export interface EditorAnchors extends AnchorContext {
  rects: {
    cursor: AnchorRect | null
    selection: AnchorRect | null
    link: AnchorRect | null
    table: AnchorRect | null
    block: AnchorRect | null
  }
}

const LINK_KINDS = {
  Wikilink: 'wikilink',
  Embed: 'embed',
  Link: 'markdown',
} as const

/**
 * The innermost node whose name is in `names` enclosing `pos`. A cursor is
 * resolved on both sides (same pattern as `enclosing` in tree.ts), so the
 * node is found whether the cursor sits at its start or its end.
 */
function enclosingAny(state: EditorState, pos: number, names: Set<string>): SyntaxNode | null {
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    for (; node; node = node.parent) {
      if (names.has(node.name)) return node
    }
  }
  return null
}

const LINK_NODES = new Set(Object.keys(LINK_KINDS))
const TABLE_NODE = new Set(['Table'])
/** Row-shaped children of `Table`: the header counts as row 0. */
const ROW_NODES = new Set(['TableHeader', 'TableRow'])

function linkAt(state: EditorState, pos: number): AnchorContext['link'] {
  const node = enclosingAny(state, pos, LINK_NODES)
  if (!node) return null
  const kind = LINK_KINDS[node.name as keyof typeof LINK_KINDS]
  if (kind === 'markdown') {
    const url = node.getChild('URL')
    return {
      kind,
      from: node.from,
      to: node.to,
      target: url ? linkDestination(state.sliceDoc(url.from, url.to)) : '',
    }
  }
  const target = node.getChild('WikilinkTarget')
  const alias = node.getChild('WikilinkAlias')
  return {
    kind,
    from: node.from,
    to: node.to,
    target: target ? state.sliceDoc(target.from, target.to) : '',
    ...(alias ? { alias: state.sliceDoc(alias.from, alias.to) } : {}),
  }
}

/** Gap distance from `pos` to a range (0 when inside). */
function distance(node: { from: number; to: number }, pos: number): number {
  return Math.max(node.from - pos, pos - node.to, 0)
}

/** The child of `row` in `names` nearest to `pos`; ties go to the earlier one. */
function nearestChild(row: SyntaxNode, pos: number, names: Set<string>): SyntaxNode | null {
  let best: SyntaxNode | null = null
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (!names.has(child.name)) continue
    if (!best || distance(child, pos) < distance(best, pos)) best = child
  }
  return best
}

/**
 * The cells of a table row, in column order. Lezer emits no TableCell for a
 * cell holding only whitespace, so cells are cut at the row's TableDelimiter
 * pipes instead: each gap between pipes is a cell, minus the empty gaps an
 * outer `|` leaves at either end. A gap carrying a TableCell reports that
 * node's range; a blank gap reports the span between its pipes.
 */
function rowCells(row: SyntaxNode): { from: number; to: number }[] {
  const gaps: { from: number; to: number }[] = []
  const cells: (SyntaxNode | null)[] = []
  let start = row.from
  let cell: SyntaxNode | null = null
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TableDelimiter') {
      gaps.push({ from: start, to: child.from })
      cells.push(cell)
      start = child.to
      cell = null
    } else if (child.name === 'TableCell') {
      cell = child
    }
  }
  gaps.push({ from: start, to: row.to })
  cells.push(cell)
  const out = gaps.map((gap, i) => cells[i] ?? gap)
  // An outer pipe leaves an empty gap at the row's edge, which is no cell.
  if (out.length > 1 && gaps.at(-1)!.from === row.to && !cells.at(-1)) out.pop()
  if (out.length > 1 && gaps[0]!.to === row.from && !cells[0]) out.shift()
  return out
}

function tableAt(state: EditorState, pos: number): AnchorContext['table'] {
  const table = enclosingAny(state, pos, TABLE_NODE)
  if (!table) return null
  // A cursor on a pipe or on the `|---|` delimiter line is inside the Table
  // but in no row/cell; snap to the nearest row, then the nearest cell in it,
  // so the anchor always names a real cell.
  const row = nearestChild(table, pos, ROW_NODES)
  if (!row) return null
  const cells = rowCells(row)
  let colIndex = 0
  for (let i = 1; i < cells.length; i++) {
    if (distance(cells[i]!, pos) < distance(cells[colIndex]!, pos)) colIndex = i
  }
  const cell = cells[colIndex]!
  let rowIndex = 0
  for (let sib = row.prevSibling; sib; sib = sib.prevSibling) {
    if (ROW_NODES.has(sib.name)) rowIndex++
  }
  return {
    from: table.from,
    to: table.to,
    row: rowIndex,
    col: colIndex,
    cell: { from: cell.from, to: cell.to },
  }
}

/** The anchor context at the main selection head, from state alone. */
export function anchorContext(state: EditorState): AnchorContext {
  const main = state.selection.main
  const pos = main.head
  const block = blockAt(state, pos)
  return {
    cursor: { pos, line: state.doc.lineAt(pos).number },
    selection: !main.empty && !inCode(state, pos) ? { from: main.from, to: main.to } : null,
    link: linkAt(state, pos),
    table: tableAt(state, pos),
    block: block ? { from: block.from, to: block.to, name: block.name } : null,
  }
}

/**
 * `coordsAtPos` as a {@link AnchorRect}; null when the view can't measure `pos`.
 * A position inside an open table cell editor is measured there.
 */
function posRect(view: EditorView, pos: number): AnchorRect | null {
  const cell = cellEditorPos(view, pos)
  try {
    const c = cell ? cell.inner.coordsAtPos(cell.pos) : view.coordsAtPos(pos)
    return c ? { left: c.left, top: c.top, right: c.right, bottom: c.bottom } : null
  } catch {
    // A headless DOM (happy-dom) has no layout; treat as unmeasurable.
    return null
  }
}

/** Union of the endpoint rects of `[from, to]`; null when either is unmeasurable. */
function rangeRect(view: EditorView, from: number, to: number): AnchorRect | null {
  const a = posRect(view, from)
  const b = posRect(view, to)
  if (!a || !b) return null
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }
}

/** {@link anchorContext} plus screen rects measured from the live view. */
export function readAnchors(view: EditorView): EditorAnchors {
  const context = anchorContext(view.state)
  const range = (r: { from: number; to: number } | null): AnchorRect | null =>
    r ? rangeRect(view, r.from, r.to) : null
  return {
    ...context,
    rects: {
      cursor: posRect(view, context.cursor.pos),
      selection: range(context.selection),
      link: range(context.link),
      table: range(context.table),
      block: range(context.block),
    },
  }
}

/**
 * True on the one update where the parsed prefix reaches the end of the
 * cursor's line — the whole line, because the node under the cursor can end
 * past it. The parse worker dispatches a transaction per work slice, so the
 * broader {@link treeAdvanced} would re-measure on every slice of a long parse.
 * `syntaxTreeAvailable` can't stand in here: it reads the live, mutable
 * `ParseContext`, which both states share, so it reports the same answer for
 * each.
 */
function treeJustReachedCursor(update: ViewUpdate): boolean {
  if (!treeAdvanced(update)) return false
  const lineEnd = update.state.doc.lineAt(update.state.selection.main.head).to
  return (
    syntaxTree(update.startState).length < lineEnd && syntaxTree(update.state).length >= lineEnd
  )
}

/**
 * An update listener calling `cb` with fresh anchors whenever the document,
 * selection, or viewport changed, or the parse reached the cursor. Anchors
 * derive entirely from `syntaxTree(state)`, so a cursor beyond the parsed
 * prefix reads as null until that last case fires.
 *
 * @experimental
 */
export function anchorsListener(cb: (anchors: EditorAnchors) => void): Extension {
  return EditorView.updateListener.of((update) => {
    if (
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      treeJustReachedCursor(update)
    ) {
      cb(readAnchors(update.view))
    }
  })
}
