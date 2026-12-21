/**
 * Table clipboard: reading a clipboard into a grid of cell texts.
 * What needs no DOM or parser (TSV, CSV, HTML writing, where a pasted grid
 * lands) lives in `@osdlc/gfm-table`; the changes that write a grid are
 * planned in `table-writes.ts`.
 */

import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState, type Extension } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import {
  CELL_SOURCE_ATTR,
  type CellGrid,
  cellTextFromSource,
  clipboardLines,
  gridFromCsvPaste,
  gridFromTsv,
  rectangular,
} from '@osdlc/gfm-table'
import { type TableModel, tableModel } from './table-model.ts'

export { htmlFromGrid, pasteRect, tsvFromGrid } from '@osdlc/gfm-table'

/**
 * The first `<table>` in clipboard HTML, as cell text. The HTML is parsed
 * into an inert document and only text is read; nothing of it reaches the
 * page. Null when text other than tables stands beside it. Cells the editor
 * copied carry their markdown in {@link CELL_SOURCE_ATTR}.
 */
export function gridFromHtml(html: string): CellGrid | null {
  if (typeof DOMParser === 'undefined') return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const table = doc.querySelector('table')
  if (!table) return null
  // A table inside prose (a copied web page) is text, not a grid.
  const rest = doc.body.cloneNode(true) as HTMLElement
  for (const el of rest.querySelectorAll('table, style, script, template, noscript')) el.remove()
  if ((rest.textContent ?? '').trim() !== '') return null
  const rows: string[][] = []
  // Per column, how many more rows a `rowspan` from above still covers: those
  // rows leave the cell out of their markup, so it is held open here.
  const covered: number[] = []
  const skipCovered = (row: string[]): void => {
    while ((covered[row.length] ?? 0) > 0) {
      covered[row.length]!--
      row.push('')
    }
  }
  for (const tr of table.querySelectorAll('tr')) {
    if (tr.closest('table') !== table) continue
    const row: string[] = []
    for (const cell of tr.children) {
      if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue
      skipCovered(row)
      const source = cell.getAttribute(CELL_SOURCE_ATTR)
      const colspan = Math.min(Number(cell.getAttribute('colspan')) || 1, 100)
      const rowspan = Math.min(Number(cell.getAttribute('rowspan')) || 1, 100)
      for (let i = 0; i < colspan; i++) {
        if (rowspan > 1) covered[row.length] = rowspan - 1
        row.push(i === 0 ? (source ?? (cell.textContent ?? '').replace(/\s+/g, ' ').trim()) : '')
      }
    }
    // Covered columns past the row's last cell.
    while (covered.slice(row.length).some((n) => n > 0)) {
      if ((covered[row.length] ?? 0) > 0) covered[row.length]!--
      row.push('')
    }
    rows.push(row)
  }
  return rectangular(rows)
}

/** Top-level `Table` nodes of `text` parsed with `lang`, and that scratch state. */
function parseTables(text: string, lang: Extension): { state: EditorState; tables: SyntaxNode[] } {
  const state = EditorState.create({ doc: text, extensions: lang })
  ensureSyntaxTree(state, state.doc.length, 1000)
  const tables: SyntaxNode[] = []
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'Table') tables.push(node)
  }
  return { state, tables }
}

/** The one table spanning every line of `state`, if that is what it holds. */
function wholeTable(state: EditorState, tables: SyntaxNode[]): TableModel | null {
  const table = tables[0]
  if (tables.length !== 1 || !table) return null
  if (state.doc.lineAt(table.from).number !== 1) return null
  if (state.doc.lineAt(table.to).number !== state.doc.lines) return null
  return tableModel(state, table)
}

function rowTexts(state: EditorState, model: TableModel, from: number): string[][] {
  return model.rows
    .slice(from)
    .map((row) =>
      row.cells.map(
        (cell) => cellTextFromSource(state.sliceDoc(cell.content.from, cell.content.to)).text,
      ),
    )
}

/** A header and delimiter for parsing bare rows; Lezer keeps every body cell. */
const SCRATCH_HEAD = '| x |\n| --- |\n'

/**
 * Markdown table rows, parsed by the Lezer markdown parser (`lang`). A whole
 * table (header and delimiter row) gives every row, header included. Bare
 * rows are parsed under a scratch header, and each must start with a pipe,
 * so prose or a shell pipeline with a stray `|` stays text.
 */
export function gridFromMarkdown(text: string, lang: Extension): CellGrid | null {
  const lines = clipboardLines(text)
  const body = lines.join('\n')
  const own = parseTables(body, lang)
  const whole = wholeTable(own.state, own.tables)
  if (whole) {
    if (whole.rows.some((row) => row.pipes.length === 0)) return null
    return rectangular(rowTexts(own.state, whole, 0))
  }
  const scratch = parseTables(SCRATCH_HEAD + body, lang)
  const model = wholeTable(scratch.state, scratch.tables)
  if (!model || model.rows.length !== lines.length + 1) return null
  const rows = model.rows.slice(1)
  if (rows.some((row) => row.pipes[0] !== row.from)) return null
  return rectangular(rowTexts(scratch.state, model, 1))
}

/** The markdown language of `state`, for {@link gridFromMarkdown}. */
export function markdownOf(state: EditorState): Extension {
  return state.facet(language)?.extension ?? markdown({ base: markdownLanguage })
}

/** What a paste offers: its HTML and plain text, either possibly empty. */
export interface ClipboardText {
  html: string
  text: string
}

export function clipboardText(data: DataTransfer | null): ClipboardText {
  return { html: data?.getData('text/html') ?? '', text: data?.getData('text/plain') ?? '' }
}

/**
 * A tabular clipboard as a grid: an HTML table, else TSV, else markdown
 * rows, else CSV. Null when it is none of those.
 */
export function gridFromClipboard(data: ClipboardText, lang: Extension): CellGrid | null {
  return (
    (data.html ? gridFromHtml(data.html) : null) ??
    (data.text
      ? (gridFromTsv(data.text) ?? gridFromMarkdown(data.text, lang) ?? gridFromCsvPaste(data.text))
      : null)
  )
}
