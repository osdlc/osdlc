/**
 * The data model `DsDataGrid` renders: typed columns, rows of typed cells, and
 * the pure helpers a source adapter (CSV, markdown table, Bases view) uses to
 * build them. No DOM and no Vue.
 *
 * Layer utils are auto-imported into every consumer, so every export carries
 * a `dsGrid` / `DsGrid` / `DGRID_` prefix.
 *
 * @experimental
 */

export type DsGridColumnType = 'text' | 'number' | 'date' | 'checkbox' | 'list' | 'link'

export interface DsGridLink {
  label: string
  /** Where the link points: a vault path, a URL. The grid emits it; the host navigates. */
  target?: string
}

export type DsGridValue = string | number | boolean | string[] | DsGridLink | null

export interface DsGridColumn {
  id: string
  label: string
  type: DsGridColumnType
  /** Starting width in px. The grid's `widths` model wins once the user resizes. */
  width?: number
  align?: 'start' | 'end' | 'center'
  sortable?: boolean
  /** Only read when the grid is `editable`. Defaults to true there. */
  editable?: boolean
}

export interface DsGridRow {
  key: string
  cells: Record<string, DsGridValue>
  /**
   * Rows sharing a `group` render under one group header, in first-seen order.
   * Once any row has one, the rows without one form a group headed `—`. The
   * header shows this text unless the grid's `groups` gives the group a label.
   */
  group?: string
  /** A problem with the whole row, e.g. a ragged CSV record. */
  issue?: string
  /** Problems with single cells, by column id. */
  cellIssues?: Record<string, string>
}

/** One value worked out from a column, such as its sum. The host works it out; the grid draws it. */
export interface DsGridSummary {
  /** What the value is, shown in front of it: `Sum`, `Average`. */
  name: string
  /** Formatted as a cell is, a number with its column's digit grouping. An empty value shows as `—`. */
  value: DsGridValue
}

/** What the grid shows in one group's header, besides its row count. */
export interface DsGridGroup {
  /** The header's text. Defaults to the group's key; two groups may share one. */
  label?: string
  /** The group's own summaries, by column id. */
  summaries?: Record<string, DsGridSummary>
}

export interface DsGridSort {
  column: string
  dir: 'asc' | 'desc'
}

/**
 * Width per type, in px. A checkbox column starts at it; the grid fits every
 * other column to its content, up to 1.6 times this.
 */
export const DGRID_TYPE_WIDTH: Record<DsGridColumnType, number> = {
  text: 200,
  number: 112,
  date: 120,
  checkbox: 76,
  list: 200,
  link: 200,
}

export const DGRID_MIN_WIDTH = 56

/** What separates list items in raw text, as an adapter reads it and the grid's editor writes it. */
export const DGRID_LIST_SEPARATOR = ';'

const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' })
const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 })
const plainNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6, useGrouping: false })

export function dsGridIsEmpty(value: DsGridValue): boolean {
  return (
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'number' && Number.isNaN(value))
  )
}

/**
 * The value as plain text: what a cell shows, its tooltip, and what sort
 * falls back to. `grouping` sets digit grouping for a number column; left
 * out, a number groups from 10,000 so years read as written. The grid sets
 * it per column so one column never mixes the two.
 */
export function dsGridText(value: DsGridValue, type: DsGridColumnType, grouping?: boolean): string {
  if (value === null) return ''
  if (Array.isArray(value)) return value.join(', ')
  if (typeof value === 'object') return value.label
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (type !== 'number') return String(value)
    const text = ((grouping ?? Math.abs(value) >= 10_000) ? numberFormat : plainNumber).format(
      value,
    )
    // A number too small for six decimals shows as JavaScript writes it (`3.2e-8`), not as zero.
    return value !== 0 && (text === '0' || text === '-0') ? String(value) : text
  }
  return value
}

/**
 * Compare two non-empty cells of one column, ascending. The caller puts empty cells last in both
 * directions and flips the rest.
 *
 * A number sorts before any non-number cell, and in a checkbox column a boolean before any stray
 * text, so ascending puts the strays after the values and descending (flipped by the caller) before
 * them. Collating a number against a stray string is not transitive (`10,000` collates as 10, so
 * 10000 < '50x' < 9999), and a sort with an inconsistent comparator leaves the values out of order.
 */
export function dsGridCompare(a: DsGridValue, b: DsGridValue, type: DsGridColumnType): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'number' || typeof b === 'number') return typeof a === 'number' ? -1 : 1
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (type === 'checkbox' && (typeof a === 'boolean' || typeof b === 'boolean'))
    return typeof a === 'boolean' ? -1 : 1
  return collator.compare(dsGridText(a, type), dsGridText(b, type))
}

/**
 * Rows in sort order. Stable, keeps groups together in their first-seen
 * order, and puts empty cells last whichever way the sort runs.
 */
export function dsGridSortRows(
  rows: readonly DsGridRow[],
  columns: readonly DsGridColumn[],
  sort: DsGridSort | null,
): DsGridRow[] {
  const column = sort ? columns.find((c) => c.id === sort.column) : undefined
  const grouped = rows.some((r) => r.group !== undefined)
  if (!column && !grouped) return [...rows]
  const groupOrder = new Map<string, number>()
  if (grouped)
    for (const r of rows)
      if (!groupOrder.has(r.group ?? '')) groupOrder.set(r.group ?? '', groupOrder.size)
  const sign = sort?.dir === 'desc' ? -1 : 1
  const indexed = rows.map((row, index) => ({ row, index }))
  indexed.sort((x, y) => {
    if (grouped) {
      const g = groupOrder.get(x.row.group ?? '')! - groupOrder.get(y.row.group ?? '')!
      if (g !== 0) return g
    }
    if (column) {
      const a = x.row.cells[column.id] ?? null
      const b = y.row.cells[column.id] ?? null
      const ea = dsGridIsEmpty(a)
      const eb = dsGridIsEmpty(b)
      if (ea !== eb) return ea ? 1 : -1
      if (!ea) {
        const c = dsGridCompare(a, b, column.type)
        if (c !== 0) return c * sign
      }
    }
    return x.index - y.index
  })
  return indexed.map((i) => i.row)
}

const NUMBER = /^[-+]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const BOOLEAN = /^(true|false|yes|no|y|n|x|✓)$/i
const URL_LIKE = /^(https?:\/\/|\[\[)/i

/** Share of non-empty samples that must agree before a column takes a type. */
export const DGRID_INFER_AGREEMENT = 0.8

/**
 * Whether number text survives `Number()` as written. A zero-padded code (`02134`) would lose
 * its zeros, an integer past 2^53 its last digits, and `1e999` is past the largest number, so all
 * three stay text.
 */
function holdsAsNumber(v: string): boolean {
  const digits = v.replace(/,/g, '').replace(/^[-+]/, '')
  if (/^0\d/.test(digits)) return false
  if (/e/i.test(digits)) return Number.isFinite(Number(digits))
  return Number.isSafeInteger(Math.trunc(Number(digits)))
}

/** Whether raw text reads as a value of the type. Empty text fits every type. */
export function dsGridFits(raw: string, type: DsGridColumnType): boolean {
  const v = raw.trim()
  if (v === '') return true
  switch (type) {
    case 'number':
      return NUMBER.test(v) && holdsAsNumber(v)
    case 'date':
      return ISO_DATE.test(v)
    case 'checkbox':
      return BOOLEAN.test(v)
    case 'link':
      return URL_LIKE.test(v)
    default:
      return true
  }
}

/**
 * Guess a column's type from its raw text: the first of number, date,
 * checkbox and link that at least {@link DGRID_INFER_AGREEMENT} of the
 * non-empty samples fit. The rest stay as written and show as mistyped.
 */
export function dsGridInferType(samples: readonly string[]): DsGridColumnType {
  const values = samples.map((s) => s.trim()).filter((s) => s !== '')
  if (values.length === 0) return 'text'
  for (const type of ['number', 'date', 'checkbox', 'link'] as const) {
    const fit = values.filter((v) => dsGridFits(v, type)).length
    if (fit / values.length >= DGRID_INFER_AGREEMENT) return type
  }
  return 'text'
}

/** Raw text to a typed value. `listSeparator` splits list cells. */
export function dsGridCoerce(
  raw: string,
  type: DsGridColumnType,
  listSeparator = DGRID_LIST_SEPARATOR,
): DsGridValue {
  const text = raw.trim()
  if (text === '') return null
  switch (type) {
    case 'number': {
      if (!dsGridFits(text, 'number')) return raw
      return Number(text.replace(/,/g, ''))
    }
    case 'checkbox':
      return BOOLEAN.test(text) ? /^(true|yes|y|x|✓)$/i.test(text) : raw
    case 'list':
      return text
        .split(listSeparator)
        .map((s) => s.trim())
        .filter(Boolean)
    case 'link': {
      if (!URL_LIKE.test(text)) return raw
      const wiki = /^\[\[([^\]|]+)(\|([^\]]+))?\]\]$/.exec(text)
      if (wiki) return { label: wiki[3] ?? wiki[1]!, target: wiki[1]! }
      return { label: text.replace(/^https?:\/\//, ''), target: text }
    }
    case 'date':
      // Trimmed when it fits, as `dsGridFits` judged it: a leading space would collate first.
      return ISO_DATE.test(text) ? text : raw
    default:
      return raw
  }
}

/** How a table file shows: as the grid, or as its raw text. */
export type DsGridFileView = 'table' | 'source'

/** The two views of a table file, in switch order, as every app labels them. */
export const DGRID_FILE_VIEWS: readonly { id: DsGridFileView; label: string }[] = [
  { id: 'table', label: 'Table' },
  { id: 'source', label: 'Source' },
]

/** Checkbox words that pair up, checked word first. `x` and `✓` pair with an empty cell. */
const CHECKBOX_PAIRS: readonly (readonly [string, string])[] = [
  ['true', 'false'],
  ['yes', 'no'],
  ['y', 'n'],
  ['x', ''],
  ['✓', ''],
]

/** `word` in the case of `like`: all capitals, a capital first, or as it is. */
function inCaseOf(word: string, like: string): string {
  if (like !== like.toLowerCase() && like === like.toUpperCase()) return word.toUpperCase()
  if (like.charAt(0) !== like.charAt(0).toLowerCase())
    return word.charAt(0).toUpperCase() + word.slice(1)
  return word
}

/** The pair a non-empty checkbox word belongs to. */
function checkboxPair(text: string): readonly [string, string] | undefined {
  const t = text.trim().toLowerCase()
  if (t === '') return undefined
  return CHECKBOX_PAIRS.find(([yes, no]) => t === yes || t === no)
}

/**
 * The text a checkbox cell is written with once toggled to `next`, in the
 * words its file already uses, so a toggle changes the value and nothing
 * else. `raw` is the cell's current text.
 *
 * - A word with a pair swaps within it and keeps its case: `true` ↔ `false`,
 *   `Yes` ↔ `No`, `y` ↔ `n`, `TRUE` → `FALSE`.
 * - `x` and `✓` mean checked and pair with an empty cell: unchecking empties
 *   the cell, and checking an empty cell writes the mark.
 * - An empty or unrecognised cell takes the words most of `samples` (other
 *   raw texts of the column) use, in the case of the first of them. With no
 *   word to go by, `true` / `false`.
 */
export function dsGridCheckboxText(
  raw: string,
  next: boolean,
  samples: readonly string[] = [],
): string {
  const own = checkboxPair(raw)
  if (own) return inCaseOf(own[next ? 0 : 1], raw.trim())
  const counts = new Map<string, { pair: readonly [string, string]; like: string; n: number }>()
  let best: { pair: readonly [string, string]; like: string; n: number } | undefined
  for (const sample of samples) {
    const pair = checkboxPair(sample)
    if (!pair) continue
    const entry = counts.get(pair[0]) ?? { pair, like: sample.trim(), n: 0 }
    entry.n++
    counts.set(pair[0], entry)
    if (!best || entry.n > best.n) best = entry
  }
  return inCaseOf((best?.pair ?? CHECKBOX_PAIRS[0]!)[next ? 0 : 1], best?.like ?? '')
}
