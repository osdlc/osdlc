/**
 * Turn read table data into `DDataGrid` columns and rows: header cells and
 * rows of raw text in, typed columns and cells out. The readers live in
 * `@osdlc/gfm-table` (`readDelimited`, `tableGrid`). These adapters do not
 * call it, so the inputs are declared here by shape; writing an edit back
 * does, and lives in `dataGridEdit.ts`.
 *
 * Layer utils are auto-imported into every consumer, so every export carries
 * a `dGrid` / `DGrid` prefix.
 */
import {
  dGridCoerce,
  dGridFits,
  dGridInferType,
  type DGridColumn,
  type DGridColumnType,
  type DGridRow,
  type DGridValue,
} from './dataGrid'

/** A problem reading the source, at a 1-based line. */
export interface DGridSourceIssue {
  line: number
  message: string
}

/** What a source adapter hands the grid and its host. */
export interface DGridSource {
  columns: DGridColumn[]
  rows: DGridRow[]
  issues: DGridSourceIssue[]
  /** What the reader decided (delimiter, header), for a toolbar. */
  meta: Record<string, string>
  /**
   * The raw text the grid was built from, by reference (never copied): what
   * a file host opens an edit with, and how it maps a row key or column id
   * back to a record and field. See {@link dGridRawField}.
   */
  raw?: DGridRaw
}

/** The raw text behind a source: its header cells and records, as the reader returned them. */
export interface DGridRaw {
  header: readonly string[] | null
  rows: readonly DGridRecord[]
  /** The prefix the row keys and column ids carry. */
  idPrefix: string
}

/** One row of raw text. */
export interface DGridRecord {
  fields: readonly string[]
  /** 1-based source line, for the row's issue text. */
  line?: number
  issue?: string
}

/** GFM alignment words, as `@osdlc/gfm-table` reads them. */
export type DGridSourceAlign = 'none' | 'left' | 'center' | 'right'

export interface DGridRecordsInput {
  /** Header cells; null labels the columns `Column N`. */
  header: readonly string[] | null
  rows: readonly DGridRecord[]
  align?: readonly DGridSourceAlign[]
}

export interface DGridRecordsOptions {
  /** Column types fixed by the user, by header label. They win over inference. */
  types?: Record<string, DGridColumnType>
  /** Splits list cells. Default `;`. */
  listSeparator?: string
  /** Prefix for column ids (`c0`, `c1`…) and row keys (`r0`…). */
  idPrefix?: string
  /** How many rows inference samples. Default 1000. */
  sample?: number
}

const ALIGN: Record<DGridSourceAlign, DGridColumn['align']> = {
  none: undefined,
  left: 'start',
  center: 'center',
  right: 'end',
}

/**
 * Typed columns and rows from raw text. The column count is the widest of
 * the header and every row; columns past the header are `Column N`. Types
 * are inferred from the first `sample` rows. A cell that does not fit its
 * column's type keeps its text and gets a cell issue. A record's `issue`
 * becomes the row's issue, prefixed with its line.
 */
export function dGridFromRecords(
  input: DGridRecordsInput,
  options: DGridRecordsOptions = {},
): Pick<DGridSource, 'columns' | 'rows'> {
  const prefix = options.idPrefix ?? ''
  const header = input.header ?? []
  let width = header.length
  for (const r of input.rows) if (r.fields.length > width) width = r.fields.length
  const sample = input.rows.slice(0, options.sample ?? 1000)
  const columns: DGridColumn[] = []
  for (let c = 0; c < width; c++) {
    const label = header[c]?.trim() || `Column ${c + 1}`
    const type = options.types?.[label] ?? dGridInferType(sample.map((r) => r.fields[c] ?? ''))
    const column: DGridColumn = { id: `${prefix}c${c}`, label, type }
    const align = input.align?.[c]
    if (align && ALIGN[align]) column.align = ALIGN[align]
    columns.push(column)
  }
  const rows: DGridRow[] = []
  for (let n = 0; n < input.rows.length; n++) {
    const rec = input.rows[n]!
    const cells: Record<string, DGridValue> = {}
    let cellIssues: Record<string, string> | undefined
    for (let c = 0; c < width; c++) {
      const col = columns[c]!
      const raw = rec.fields[c]
      if (raw === undefined) {
        cells[col.id] = null
        continue
      }
      const value = dGridCoerce(raw, col.type, options.listSeparator)
      cells[col.id] = value
      // Coercion already decided fit for number, checkbox and link: a cell
      // that does not fit stays a string, so asking `dGridFits` again would
      // run a second regex per typed cell. A date stays a string either way,
      // and text and lists always fit.
      const mistyped =
        col.type === 'date'
          ? !dGridFits(raw, 'date')
          : col.type !== 'text' && col.type !== 'list' && typeof value === 'string'
      if (mistyped) (cellIssues ??= {})[col.id] = `Not a ${col.type}`
    }
    const row: DGridRow = { key: `${prefix}r${n}`, cells }
    if (cellIssues) row.cellIssues = cellIssues
    if (rec.issue) row.issue = rec.line === undefined ? rec.issue : `Line ${rec.line}: ${rec.issue}`
    rows.push(row)
  }
  return { columns, rows }
}

/** The shape of `readDelimited`'s result in `@osdlc/gfm-table`. */
export interface DGridDelimitedRead {
  delimiter: string
  header: readonly string[] | null
  rows: readonly DGridRecord[]
  width: number
  issues: readonly DGridSourceIssue[]
}

const DELIMITER_NAMES: Record<string, string> = {
  ',': 'comma',
  '\t': 'tab',
  ';': 'semicolon',
  '|': 'pipe',
}

/** A delimited file as a grid source, with the delimiter and header in `meta`. */
export function dGridFromDelimited(
  read: DGridDelimitedRead,
  options: DGridRecordsOptions = {},
): DGridSource {
  const { columns, rows } = dGridFromRecords(read, options)
  const headerWidth = read.header?.length ?? 0
  const unnamed = read.header ? read.width - headerWidth : 0
  return {
    columns,
    rows,
    issues: [...read.issues],
    meta: {
      delimiter: DELIMITER_NAMES[read.delimiter] ?? read.delimiter,
      header: read.header ? 'first row' : 'none',
      ...(unnamed > 0 ? { columns: `${unnamed} unnamed` } : {}),
    },
    raw: { header: read.header, rows: read.rows, idPrefix: options.idPrefix ?? '' },
  }
}

/** The index in a `${prefix}${letter}${n}` id, or null when `id` is not one. */
function indexIn(id: string, prefix: string, letter: 'r' | 'c'): number | null {
  const head = `${prefix}${letter}`
  if (!id.startsWith(head)) return null
  const rest = id.slice(head.length)
  return /^(0|[1-9]\d*)$/.test(rest) ? Number(rest) : null
}

/**
 * The record index a row key from {@link dGridFromRecords} names (`r3` → 3),
 * or null for a key it did not make. Pass the source's `idPrefix`.
 */
export function dGridRowIndex(rowKey: string, idPrefix = ''): number | null {
  return indexIn(rowKey, idPrefix, 'r')
}

/** The field index a column id from {@link dGridFromRecords} names (`c2` → 2), or null. */
export function dGridColumnIndex(columnId: string, idPrefix = ''): number | null {
  return indexIn(columnId, idPrefix, 'c')
}

/**
 * A cell's raw text, as the file wrote it (untrimmed, unquoted): what an
 * edit of that cell opens with. A padding cell of a short row is `''`.
 * Undefined when the source carries no raw text or the key or id is not its.
 */
export function dGridRawField(
  source: Pick<DGridSource, 'raw'>,
  rowKey: string,
  columnId: string,
): string | undefined {
  const raw = source.raw
  if (!raw) return undefined
  const r = dGridRowIndex(rowKey, raw.idPrefix)
  const c = dGridColumnIndex(columnId, raw.idPrefix)
  const record = r === null ? undefined : raw.rows[r]
  if (!record || c === null) return undefined
  return record.fields[c] ?? ''
}

/**
 * A header cell's raw text, or undefined when the source has no header row.
 * A column past the header's end is `''`.
 */
export function dGridRawHeader(
  source: Pick<DGridSource, 'raw'>,
  columnId: string,
): string | undefined {
  const raw = source.raw
  if (!raw?.header) return undefined
  const c = dGridColumnIndex(columnId, raw.idPrefix)
  return c === null ? undefined : (raw.header[c] ?? '')
}

/** The shape of `tableGrid`'s result in `@osdlc/gfm-table`. */
export interface DGridTableRead {
  header: readonly string[]
  align: readonly DGridSourceAlign[]
  rows: readonly (readonly string[])[]
  issues: readonly { line: number; row: number; message: string }[]
}

/** A markdown table as a grid source. Ragged rows carry their issue. */
export function dGridFromTable(
  table: DGridTableRead,
  options: DGridRecordsOptions = {},
): DGridSource {
  const byRow = new Map(table.issues.map((i) => [i.row, i]))
  const records: DGridRecord[] = table.rows.map((fields, n) => {
    const issue = byRow.get(n)
    return issue ? { fields, line: issue.line, issue: issue.message } : { fields }
  })
  const { columns, rows } = dGridFromRecords(
    { header: table.header, rows: records, align: table.align },
    { idPrefix: 'm', ...options },
  )
  return {
    columns,
    rows,
    issues: table.issues.map(({ line, message }) => ({ line, message })),
    meta: { source: 'markdown table' },
  }
}
