/**
 * Table geometry and rendering shared by the tables plugin and its cell
 * editor: a Lezer `Table` node read into rows and cells, the
 * table's own markdown, and the cached rendered HTML.
 */

import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { renderToHtmlSync } from '@osdlc/markdown-render'
import { syntaxTree } from '@codemirror/language'
import {
  type ColumnAlign,
  EMPTY_ROW,
  parseAlign,
  rowFromPipes,
  splitRow,
  type TableRowSpan,
} from '@osdlc/gfm-table'
import { pluginsFacet } from '../plugin.ts'
import { optionsFacet } from '../state.ts'
import { enclosing } from '../tree.ts'
import { hydrateImages } from './embeds.ts'
import { hydrateMath } from './math.ts'
import { BoundedCache } from './widget-support.ts'

// ── Tree-driven table geometry ──────────────────────────────────────────────

export {
  type ColumnAlign,
  EMPTY_ROW,
  type TableCellSpan,
  type TableRowSpan,
} from '@osdlc/gfm-table'

/** A whole table, read from the Lezer `Table` node. */
export interface TableModel {
  table: SyntaxNode
  /** Header + body rows in navigation order; the delimiter row is separate. */
  rows: TableRowSpan[]
  delimiter: TableRowSpan | null
  align: ColumnAlign[]
  /** Header cell count — the table's nominal width. */
  columns: number
}

/** Header/body row: pipes are the row's direct `TableDelimiter` children. */
function parseRow(state: EditorState, row: SyntaxNode): TableRowSpan {
  const pipes: number[] = []
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TableDelimiter') pipes.push(child.from)
  }
  return rowFromPipes(state.sliceDoc(row.from, row.to), row.from, pipes)
}

/**
 * The delimiter row is one leaf `TableDelimiter` node spanning its whole
 * line, so its pipes are found by splitting the node's own slice — content
 * of a tree-located node, not doc-wide parsing.
 */
function parseDelimiterRow(state: EditorState, node: SyntaxNode): TableRowSpan {
  return splitRow(state.sliceDoc(node.from, node.to), node.from)
}

/** Read a `Table` node into a {@link TableModel}. */
export function tableModel(state: EditorState, table: SyntaxNode): TableModel {
  const rows: TableRowSpan[] = []
  let delimiter: TableRowSpan | null = null
  for (let child = table.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TableHeader' || child.name === 'TableRow') {
      rows.push(parseRow(state, child))
    } else if (child.name === 'TableDelimiter') {
      delimiter = parseDelimiterRow(state, child)
    }
  }
  const align = (delimiter?.cells ?? []).map((cell) =>
    parseAlign(state.sliceDoc(cell.content.from, cell.content.to)),
  )
  return { table, rows, delimiter, align, columns: rows[0]?.cells.length ?? 0 }
}

/**
 * The table's markdown, assembled from its tree row lines.
 *
 * Not `sliceDoc(table.from, table.to)`: inside a container (blockquote,
 * callout, list item) the `Table` node starts after the first line's prefix
 * while every later line still carries its own, so a raw slice hands the
 * renderer stray `> ` / indent marks. Each row node spans just its own line's
 * table text, so joining them yields the table alone.
 *
 * The join is a literal '\n', not `state.lineBreak`: this string is render
 * input and is never written back to the document.
 */
export function tableSource(state: EditorState, table: SyntaxNode): string {
  const lines: string[] = []
  for (let child = table.firstChild; child; child = child.nextSibling) {
    const { name } = child
    if (name === 'TableHeader' || name === 'TableRow' || name === 'TableDelimiter') {
      lines.push(state.sliceDoc(child.from, child.to))
    }
  }
  return lines.join('\n')
}

/** The `Table` node enclosing the main selection, or null. */
export function tableAtSelection(state: EditorState): SyntaxNode | null {
  const { from, to } = state.selection.main
  return enclosing(state, from, to, 'Table')
}

/**
 * `pos` moved onto the table row of its own line. Inside a blockquote,
 * callout or list item (or on an indented row) each row node starts after
 * its line's prefix, so a cursor in that prefix sits before the row's `from`
 * and the index helpers below would read it as the previous row's last cell.
 */
export function tablePos(state: EditorState, model: TableModel, pos: number): number {
  const line = state.doc.lineAt(pos)
  for (const span of model.delimiter ? [...model.rows, model.delimiter] : model.rows) {
    if (span.from >= line.from && span.from <= line.to) return Math.max(pos, span.from)
  }
  return pos
}

/** Index into `model.rows` of the row at `pos`; the delimiter line maps to the header. */
export function rowIndexAt(model: TableModel, pos: number): number {
  let index = 0
  for (let i = 0; i < model.rows.length; i++) {
    if (pos >= model.rows[i]!.from) index = i
  }
  return index
}

/** Cell index at `pos` within a row-shaped span, clamped into the row. */
export function cellIndexAt(row: TableRowSpan, pos: number): number {
  let index = 0
  for (let i = 0; i < row.cells.length; i++) {
    if (pos >= row.cells[i]!.from) index = i
  }
  return index
}

/** Column index at `pos`: from the delimiter row when the cursor sits on it. */
export function columnIndexAt(model: TableModel, pos: number): number {
  const { delimiter } = model
  if (delimiter && pos >= delimiter.from && pos <= delimiter.to) {
    return cellIndexAt(delimiter, pos)
  }
  return cellIndexAt(model.rows[rowIndexAt(model, pos)] ?? EMPTY_ROW, pos)
}

// ── Rendering ───────────────────────────────────────────────────────────────

/**
 * Rendered-table HTML per source. 64 entries covers every table on screen in
 * a large note; the character cap (key plus HTML) bounds memory when the
 * tables are large.
 */
export const TABLE_HTML_CACHE_MAX = 64
export const TABLE_HTML_CACHE_CHARS = 4_000_000
export const tableHtmlCache = new BoundedCache<string>(
  TABLE_HTML_CACHE_MAX,
  TABLE_HTML_CACHE_CHARS,
  (key, html) => key.length + html.length,
)

/** True when the `core.math` plugin is enabled, so table cells render `$…$`. */
export function mathEnabled(state: EditorState): boolean {
  return state.facet(pluginsFacet).plugins.some((plugin) => plugin.id === 'core.math')
}

/**
 * Cached `renderToHtmlSync` of one table's source. With `math`, cells parse
 * `$…$` into `code.math-inline` placeholders that `hydrateMath` turns into
 * KaTeX; the cache key carries the flag because the output differs.
 */
export function renderTableHtml(source: string, math = false): string {
  const key = math ? `\0math\0${source}` : source
  let html = tableHtmlCache.get(key)
  if (html === undefined) {
    html = renderToHtmlSync(source, { math })
    tableHtmlCache.set(key, html)
  }
  return html
}

/**
 * Sources of the table's markdown images the sanitizer strips (`data:` and
 * `blob:` URLs), in document order. The renderer drops their `src`, so the
 * widget carries them and {@link hydrateTableCells} puts them back.
 */
export function tableImageUrls(state: EditorState, table: SyntaxNode): string[] {
  const urls: string[] = []
  syntaxTree(state).iterate({
    from: table.from,
    to: table.to,
    enter: (ref) => {
      if (ref.name !== 'Image') return
      const url = ref.node.getChild('URL')
      if (!url) return false
      const raw = state.sliceDoc(url.from, url.to)
      if (/^(data|blob):/i.test(raw)) urls.push(raw)
      return false
    },
  })
  return urls
}

/**
 * Turn the renderer's placeholders in a rendered table into live content:
 * math into KaTeX (when `math`), image embeds into `<img>` through
 * `provider.assetUrl` as outside tables, and `images` (from
 * {@link tableImageUrls}) back onto the `<img>`s the sanitizer left without a
 * `src`.
 */
export function hydrateTableCells(
  root: HTMLElement,
  state: EditorState,
  math: boolean,
  images: readonly string[],
): void {
  if (math) hydrateMath(root)
  const options = state.facet(optionsFacet)
  hydrateImages(
    root,
    images,
    (target) => options?.provider.assetUrl(target, options.notePath) ?? null,
  )
}
