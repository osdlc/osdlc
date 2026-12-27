<script setup lang="ts">
// @experimental
// `DsDataGrid` — a typed, sortable, resizable grid for tabular files and
// queries: a CSV file, a markdown table, a query result.
// Presentational: it takes columns and rows already built by a source
// adapter, and emits sort, width and edit changes. It never reads a file and
// never writes one.
//
// Use it when the data is a real table: many rows, typed columns, a user who
// wants to sort and resize. For a short fixed list of records use `DsTable`.
//
// Rows are windowed past `virtualizeAt`: two spacers keep the mounted rows in
// normal flow, the usual layout for a windowed list, at a fixed row
// height. Wrapped cells need measured heights, so `overflow="wrap"` applies
// only while the grid is not windowed.
//
// Keyboard: one cell is the tab stop. Arrows, Home/End and Page Up/Down move
// it; Enter or F2 edits an editable cell; Enter on a link cell opens the link;
// Space toggles a checkbox; Escape cancels an edit. With `editableHeader`, F2
// on a header's sort button (or a double-click on it) renames the column. A
// cell whose text holds a line break edits in a textarea: Enter commits,
// Shift+Enter or Alt+Enter adds a line. The row being edited stays mounted
// while it scrolls out of the window, and an edit whose row the host has
// since changed (a reload, a change on disk) is cancelled, never written into
// whatever record now holds that key. The host applying the grid's own edits
// to that row does not count as a change.
//
// Summaries are values the host worked out: `groups` holds each group's, drawn
// in its header row, and `summaries` the whole table's, drawn in a row pinned
// to the bottom. Each sits under its own column. A summary for a column the
// grid does not have is not drawn. A link in the `#group` slot is its own tab
// stop; the arrow keys skip group headers.
//
// An edit carries both the parsed `value` and the `text` as typed. A file
// host writes the `text`, so `1.50` stays `1.50`; `editText` gives the text
// an edit opens with (the field as the file writes it), and a checkbox
// toggle's `text` keeps the column's own words (`dsGridCheckboxText`).
// Consumes: `--ds-*` tokens, DsDataState, DsEmptyState, DsDataGridCell,
// DsDataGridSummary.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Ref } from 'vue'
import DsDataGridCell from './DsDataGridCell.vue'
import DsDataGridSummary from './DsDataGridSummary.vue'
import DsDataState from './DsDataState.vue'
import DsEmptyState from './DsEmptyState.vue'
import {
  DGRID_LIST_SEPARATOR,
  DGRID_MIN_WIDTH,
  DGRID_TYPE_WIDTH,
  dsGridCheckboxText,
  dsGridFits,
  dsGridIsEmpty,
  dsGridSortRows,
  dsGridText,
  type DsGridColumn,
  type DsGridGroup,
  type DsGridLink,
  type DsGridRow,
  type DsGridSort,
  type DsGridSummary,
  type DsGridValue,
} from '../utils/dataGrid'
import { isImeKeydown } from '../utils/keys'

export interface DsGridEdit {
  rowKey: string
  columnId: string
  /** The draft parsed by column type: trimmed, a number, a list. */
  value: DsGridValue
  /**
   * The draft as typed, untrimmed: what a file host writes. For a checkbox
   * toggle, the toggled value in the cell's own words (`yes` → `no`).
   */
  text: string
}

/** A header label edited: the column's new header text, as typed. */
export interface DsGridHeaderEdit {
  columnId: string
  text: string
}

const props = withDefaults(
  defineProps<{
    columns: DsGridColumn[]
    rows: DsGridRow[]
    /** Labels and summaries of the groups, by the rows' `group`; `''` is the rows without one. */
    groups?: Record<string, DsGridGroup>
    /** Summaries of the whole table, by column id, in a row pinned to the bottom. */
    summaries?: Record<string, DsGridSummary>
    /** Cells can be edited; the grid emits `edit` and the host applies it. */
    editable?: boolean
    /**
     * The text an edit of a cell opens with, e.g. the field as its file
     * writes it. Undefined falls back to the value's own text.
     */
    editText?: (row: DsGridRow, column: DsGridColumn) => string | undefined
    /** Header labels can be renamed; the grid emits `editHeader` and the host applies it. */
    editableHeader?: boolean
    /** The text a header edit opens with. Undefined falls back to the column's label. */
    headerText?: (column: DsGridColumn) => string | undefined
    status?: 'pending' | 'error' | 'success'
    error?: unknown
    emptyTitle?: string
    emptyDescription?: string
    rowHeight?: number
    /** Window the rows from this many on, group headers included. */
    virtualizeAt?: number
    overflow?: 'ellipsis' | 'wrap'
    rowNumbers?: boolean
    /** Accessible name of the grid. */
    label?: string
    /** Shrink the frame to the columns instead of filling the width, as a table inside a note does. */
    fit?: boolean
    footer?: boolean
  }>(),
  {
    groups: undefined,
    summaries: undefined,
    editable: false,
    editText: undefined,
    editableHeader: false,
    headerText: undefined,
    status: 'success',
    error: undefined,
    emptyTitle: 'No rows',
    emptyDescription: undefined,
    rowHeight: 30,
    virtualizeAt: 200,
    overflow: 'ellipsis',
    rowNumbers: false,
    label: 'Table',
    fit: false,
    footer: true,
  },
)

defineSlots<{
  /** Controls drawn in the toolbar above the head. */
  toolbar?: () => unknown
  /** Replaces a cell's content. The default is `DsDataGridCell`. */
  cell?: (props: {
    column: DsGridColumn
    row: DsGridRow
    value: DsGridValue
    /** The column's digit grouping; pass it to `DsDataGridCell` so every row groups alike. */
    grouping: boolean | undefined
  }) => unknown
  /**
   * Replaces the name in a group's header, e.g. with a link. `group` is the
   * rows' `group`, `label` the text it replaces. The count and the summaries
   * stay.
   */
  group?: (props: { group: string; label: string; count: number }) => unknown
  /**
   * Replaces the footer's counts. `range` holds the mounted rows' positions in
   * the sorted list, from the first up to but not including the second.
   */
  footer?: (props: { rows: number; windowed: boolean; range: [number, number] }) => unknown
}>()

const emit = defineEmits<{
  edit: [edit: DsGridEdit]
  editHeader: [edit: DsGridHeaderEdit]
  openLink: [link: DsGridLink, rowKey: string]
  retry: []
}>()

const sort = defineModel<DsGridSort | null>('sort', { default: null })
const widths = defineModel<Record<string, number>>('widths', { default: () => ({}) })

type Item =
  | ({ kind: 'group'; key: string } & GroupHeading)
  | { kind: 'row'; key: string; row: DsGridRow; n: number }

const sorted = computed(() => dsGridSortRows(props.rows, props.columns, sort.value))

/**
 * An entry of a host's record; a key such as `constructor` never finds an
 * inherited member. `in` is what Vue tracks: `Object.hasOwn` alone would miss
 * an entry added to a reactive record later.
 */
function ownEntry<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && key in record && Object.hasOwn(record, key) ? record[key] : undefined
}

interface GroupHeading {
  /** The rows' `group`; `''` is the rows without one. */
  group: string
  label: string
  count: number
  layout: GroupLayout | null
}

/** Each group's heading by its rows' `group`, in first-seen order. Empty when no row has a group. */
const headings = computed(() => {
  const out = new Map<string, GroupHeading>()
  // Once any row has a group, rows without one form the group `''`, as `dsGridSortRows` orders them.
  if (!props.rows.some((r) => r.group !== undefined)) return out
  for (const { group = '' } of props.rows) {
    const heading = out.get(group)
    if (heading) {
      heading.count++
      continue
    }
    const given = ownEntry(props.groups, group)
    out.set(group, {
      group,
      label: given?.label || group || '—',
      count: 1,
      layout: groupLayout(given?.summaries),
    })
  }
  return out
})

const items = computed<Item[]>(() => {
  const out: Item[] = []
  let current: GroupHeading | undefined
  sorted.value.forEach((row, n) => {
    const heading = headings.value.get(row.group ?? '')
    if (heading && heading !== current) {
      current = heading
      out.push({ kind: 'group', key: `group:${heading.group}`, ...heading })
    }
    out.push({ kind: 'row', key: row.key, row, n })
  })
  return out
})

/**
 * A starting width per column from its content: the longest label or text
 * in the first 200 rows, at about 8 px a character, clamped. Checkbox
 * columns keep their type width. The summaries count as content, in the
 * first 200 groups too, and so does a group's name where the next column has
 * a summary and leaves it only the first.
 */
const fitted = computed<Record<string, number>>(() => {
  const sample = props.rows.slice(0, 200)
  const groupSample = [...headings.value.values()].slice(0, 200)
  const out: Record<string, number> = {}
  for (const col of props.columns) {
    if (col.type === 'checkbox') continue
    let chars = col.label.length + 2
    for (const r of sample) {
      const v = r.cells[col.id] ?? null
      const len = Array.isArray(v)
        ? v.join('').length + v.length * 3
        : dsGridText(v, col.type, true).length
      if (len > chars) chars = len
    }
    const total = ownEntry(props.summaries, col.id)
    if (total) chars = Math.max(chars, summaryLength(total, col))
    for (const { label, count, layout } of groupSample) {
      if (!layout) continue
      const summary = ownEntry(layout.summaries, col.id)
      let len = summary ? summaryLength(summary, col) : 0
      // The name and the count, with a gap after each.
      if (col === props.columns[0] && layout.span === 1)
        len += label.length + String(count).length + 3
      if (len > chars) chars = len
    }
    out[col.id] = Math.min(
      DGRID_TYPE_WIDTH[col.type] * 1.6,
      Math.max(DGRID_MIN_WIDTH + 16, chars * 8 + 24),
    )
  }
  return out
})

/** Number columns whose sampled values reach 10,000 group every value's digits. */
const grouped = computed<Record<string, boolean>>(() => {
  const sample = props.rows.slice(0, 1000)
  const out: Record<string, boolean> = {}
  for (const col of props.columns) {
    if (col.type !== 'number') continue
    out[col.id] = sample.some((r) => {
      const v = r.cells[col.id]
      return typeof v === 'number' && Math.abs(v) >= 10_000
    })
  }
  return out
})

function widthOf(col: DsGridColumn): number {
  return Math.round(
    ownEntry(widths.value, col.id) ??
      col.width ??
      ownEntry(fitted.value, col.id) ??
      DGRID_TYPE_WIDTH[col.type],
  )
}

function alignOf(col: DsGridColumn): 'start' | 'end' | 'center' {
  return col.align ?? (col.type === 'number' ? 'end' : col.type === 'checkbox' ? 'center' : 'start')
}

function summaryText(summary: DsGridSummary, col: DsGridColumn): string {
  const { value } = summary
  if (dsGridIsEmpty(value)) return '—'
  // By the value's own type: a text column can have a count. A column that does not group its
  // digits can still have a sum that needs it, so then the number decides.
  const type = typeof value === 'number' ? 'number' : col.type
  return dsGridText(value, type, ownEntry(grouped.value, col.id) || undefined)
}
/** Its characters as drawn: the name, a space and the value. */
function summaryLength(summary: DsGridSummary, col: DsGridColumn): number {
  return summary.name.length + 1 + summaryText(summary, col).length
}

interface SummaryCell {
  col: DsGridColumn
  /** Undefined for a column without a summary. */
  summary: DsGridSummary | undefined
}

/** Every column with its summary, or null when no column has one. */
function summaryCells(summaries: Record<string, DsGridSummary> | undefined): SummaryCell[] | null {
  const cells = props.columns.map((col) => ({ col, summary: ownEntry(summaries, col.id) }))
  return cells.some((c) => c.summary) ? cells : null
}

/**
 * A group's header row: its name spreads over the columns before the first one
 * with a summary. When that is the first column, the two share it.
 */
interface GroupLayout {
  first: SummaryCell
  /** How many columns the name covers. */
  span: number
  rest: SummaryCell[]
  summaries: Record<string, DsGridSummary>
}

/** Null when the group has no summary to line up. */
function groupLayout(summaries: Record<string, DsGridSummary> | undefined): GroupLayout | null {
  const cells = summaryCells(summaries)
  if (!summaries || !cells) return null
  const span = Math.max(
    1,
    cells.findIndex((c) => c.summary),
  )
  return { first: cells[0]!, span, rest: cells.slice(span), summaries }
}

/**
 * The columns a screen reader hears the name cover, the row number's included.
 * The first column's own summary is a cell of its own, so not that one when
 * the row number is there to hold the name.
 */
function headingSpan({ first, span }: GroupLayout): number {
  return props.rowNumbers && !first.summary ? span + 1 : span
}

/** The bottom row's cells, or null when no column has a summary. */
const totals = computed(() => summaryCells(props.summaries))
/** The height the pinned bottom row covers. */
const totalsHeight = computed(() => (totals.value ? props.rowHeight : 0))

const gutterWidth = computed(() => String(props.rows.length).length * 8 + 30)
const template = computed(() =>
  [props.rowNumbers ? `${gutterWidth.value}px` : '', ...props.columns.map((c) => `${widthOf(c)}px`)]
    .filter(Boolean)
    .join(' '),
)

const windowed = computed(() => items.value.length >= props.virtualizeAt)
const wrapping = computed(() => props.overflow === 'wrap' && !windowed.value)

const scroller = ref<HTMLElement | null>(null)
const head = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const viewport = ref(600)
const headHeight = ref(props.rowHeight)
const OVERSCAN = 8

const range = computed<[number, number]>(() => {
  const total = items.value.length
  if (!windowed.value) return [0, total]
  // Fewer rows can leave `scrollTop` past the end until the browser clamps the scroller.
  const max = Math.max(0, total * props.rowHeight - viewport.value)
  const top = Math.min(max, Math.max(0, scrollTop.value - headHeight.value))
  const start = Math.max(0, Math.floor(top / props.rowHeight) - OVERSCAN)
  const end = Math.min(total, Math.ceil((top + viewport.value) / props.rowHeight) + OVERSCAN)
  return [start, end]
})
/** `range` in row positions, leaving out the group headers. */
const rowRange = computed<[number, number]>(() => {
  const rows = items.value.slice(...range.value).filter((i) => i.kind === 'row')
  return rows.length > 0 ? [rows[0]!.n, rows.at(-1)!.n + 1] : [0, 0]
})
/** The item index of the row being edited, or -1. */
const editingIndex = computed(() => {
  const e = editing.value
  return e ? items.value.findIndex((i) => i.kind === 'row' && i.row.key === e.key) : -1
})

/**
 * The mounted items with their index in `items`. The row being edited is
 * pinned: outside the window it is drawn at its own offset, over the spacer,
 * so its editor never unmounts mid-edit.
 */
const visible = computed(() => {
  const [start, end] = range.value
  const out = items.value
    .slice(start, end)
    .map((item, i) => ({ item, r: start + i, pinned: false }))
  const r = editingIndex.value
  if (r >= 0 && (r < start || r >= end)) out.push({ item: items.value[r]!, r, pinned: true })
  return out
})
const padTop = computed(() => range.value[0] * props.rowHeight)
const padBottom = computed(() => (items.value.length - range.value[1]) * props.rowHeight)

let frame = 0
function onScroll(): void {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (scroller.value) scrollTop.value = scroller.value.scrollTop
  })
}

let observer: ResizeObserver | null = null
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(() => {
    if (scroller.value) viewport.value = scroller.value.clientHeight
    if (head.value) headHeight.value = head.value.offsetHeight
  })
  for (const el of [scroller.value, head.value]) if (el) observer.observe(el)
})
/** A function ref that keeps the observer on the element, which comes and goes with `status`. */
function observed(target: Ref<HTMLElement | null>) {
  return (el: unknown): void => {
    const next = (el as HTMLElement | null) ?? null
    if (target.value === next) return
    if (target.value) observer?.unobserve(target.value)
    target.value = next
    if (next) observer?.observe(next)
  }
}
const observeScroller = observed(scroller)
function scrollerRef(el: unknown): void {
  const was = scroller.value
  observeScroller(el)
  // A new scroller starts at the top.
  if (scroller.value !== was) scrollTop.value = 0
}
const headRef = observed(head)
onBeforeUnmount(() => {
  observer?.disconnect()
  if (frame) cancelAnimationFrame(frame)
})

function cycleSort(col: DsGridColumn): void {
  if (col.sortable === false) return
  const cur = sort.value?.column === col.id ? sort.value.dir : null
  sort.value =
    cur === null
      ? { column: col.id, dir: 'asc' }
      : cur === 'asc'
        ? { column: col.id, dir: 'desc' }
        : null
}

function ariaSort(col: DsGridColumn): 'ascending' | 'descending' | 'none' {
  if (sort.value?.column !== col.id) return 'none'
  return sort.value.dir === 'asc' ? 'ascending' : 'descending'
}

function startResize(event: PointerEvent, col: DsGridColumn): void {
  event.preventDefault()
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture?.(event.pointerId)
  const startX = event.clientX
  const startWidth = widthOf(col)
  const move = (e: PointerEvent): void => {
    widths.value = {
      ...widths.value,
      [col.id]: Math.max(DGRID_MIN_WIDTH, Math.round(startWidth + e.clientX - startX)),
    }
  }
  const up = (): void => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', up)
    handle.removeEventListener('pointercancel', up)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', up)
  handle.addEventListener('pointercancel', up)
}

/** A column has no widest width; a screen reader needs some `aria-valuemax` past the width it reads. */
const RESIZE_ARIA_MAX = 1000

function resizeBy(col: DsGridColumn, delta: number): void {
  widths.value = { ...widths.value, [col.id]: Math.max(DGRID_MIN_WIDTH, widthOf(col) + delta) }
}

/** Left and Right resize; with Alt, Ctrl or Meta they are the browser's own chords. */
function onResizeKeydown(event: KeyboardEvent, col: DsGridColumn): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  event.stopPropagation()
  resizeBy(col, event.key === 'ArrowLeft' ? -16 : 16)
}

function resetWidth(col: DsGridColumn): void {
  const next = { ...widths.value }
  delete next[col.id]
  widths.value = next
}

const active = ref({ r: 0, c: 0 })

function firstRowIndex(): number {
  return items.value.findIndex((i) => i.kind === 'row')
}

/**
 * The row `by` items from `from`, skipping group headers in the move
 * direction. A target clamped onto a header at the list's end walks back
 * toward `from`, so a PageUp onto a leading header lands on the first row.
 */
function step(from: number, by: number): number {
  const list = items.value
  const start = Math.min(list.length - 1, Math.max(0, from + by))
  const dir = by >= 0 ? 1 : -1
  for (const d of [dir, -dir]) {
    for (let r = start; r >= 0 && r < list.length; r += d) {
      if (list[r]?.kind === 'row') return r
    }
  }
  return from
}

/** The item holding the tab stop: the active row (else the first row) while it is mounted, else the first mounted row. */
const tabRow = computed(() => {
  const a = active.value.r
  const r = items.value[a]?.kind === 'row' ? a : firstRowIndex()
  const [start, end] = range.value
  if (r >= start && r < end) return r
  for (let i = start; i < end; i++) if (items.value[i]?.kind === 'row') return i
  return r
})

function isTabStop(r: number, c: number): boolean {
  return r === tabRow.value && c === Math.min(active.value.c, props.columns.length - 1)
}

/** Scroll the active cell's row into the window, and give the cell, when it is mounted. */
function revealActive(): HTMLElement | null {
  const { r, c } = active.value
  const el = scroller.value
  if (!el) return null
  if (windowed.value) {
    const top = headHeight.value + r * props.rowHeight
    const bottom = top + props.rowHeight
    if (top - headHeight.value < el.scrollTop) el.scrollTop = top - headHeight.value
    else {
      const height = el.clientHeight - totalsHeight.value
      if (bottom > el.scrollTop + height) el.scrollTop = bottom - height
    }
    scrollTop.value = el.scrollTop
  }
  return el.querySelector<HTMLElement>(`[data-r="${r}"][data-c="${c}"]`)
}

async function focusActive(): Promise<void> {
  revealActive()
  await nextTick()
  revealActive()?.focus()
}

/**
 * Focus a cell by row key and column id, wherever the rows and columns now put
 * it. When it is gone, focus the active cell.
 */
async function focusCell(key: string, columnId: string): Promise<void> {
  // The host applies an edit before the next tick, and that can sort the row elsewhere.
  await nextTick()
  const r = items.value.findIndex((i) => i.kind === 'row' && i.row.key === key)
  const c = props.columns.findIndex((col) => col.id === columnId)
  if (r >= 0 && c >= 0) active.value = { r, c }
  const cell = revealActive()
  if (cell) cell.focus()
  else await focusActive()
}

function onCellFocus(r: number, c: number): void {
  active.value = { r, c }
}

function onKeydown(event: KeyboardEvent): void {
  if (editing.value) return
  // Header controls own their keys. From a link inside a cell the moves still
  // apply, but Enter, F2 and Space belong to the link: only the cell itself edits.
  const target = event.target as HTMLElement
  const held = target.closest<HTMLElement>('[data-r]')
  if (!held) return
  const onCell = target === held
  // From the cell holding focus, not `active`: focus on a link inside a cell
  // does not reach the cell's own `@focus`, so `active` can be stale.
  const r = Number(held.dataset.r)
  const c = Number(held.dataset.c)
  const page = Math.max(1, Math.floor((viewport.value - totalsHeight.value) / props.rowHeight) - 1)
  const last = props.columns.length - 1
  const moves: Record<string, () => { r: number; c: number }> = {
    ArrowDown: () => ({ r: step(r, 1), c }),
    ArrowUp: () => ({ r: step(r, -1), c }),
    ArrowRight: () => ({ r, c: Math.min(last, c + 1) }),
    ArrowLeft: () => ({ r, c: Math.max(0, c - 1) }),
    PageDown: () => ({ r: step(r, page), c }),
    PageUp: () => ({ r: step(r, -page), c }),
    Home: () => (event.ctrlKey || event.metaKey ? { r: step(0, 0), c: 0 } : { r, c: 0 }),
    End: () =>
      event.ctrlKey || event.metaKey
        ? { r: step(items.value.length - 1, 0), c: last }
        : { r, c: last },
  }
  const move = moves[event.key]
  // Alt, Ctrl and Meta with a move key are the browser's (Alt+Left goes back),
  // except Ctrl or Meta with Home and End.
  const jump = event.key === 'Home' || event.key === 'End'
  if (move && (event.altKey || (!jump && (event.ctrlKey || event.metaKey)))) return
  if (move) {
    event.preventDefault()
    active.value = move()
    void focusActive()
    return
  }
  const item = items.value[r]
  const col = props.columns[c]
  if (item?.kind !== 'row' || !col || !onCell) return
  // DsDataGridCell's link button is `tabindex="-1"` to keep one tab stop, so
  // Enter on its cell is the keyboard's way to open it. Only when that button
  // is drawn: a mistyped value or a host's `#cell` content shows no such link.
  const linkButton = held.querySelector<HTMLElement>('button.dgc--link')
  if (event.key === 'Enter' && linkButton && (col.type === 'link' || !canEdit(col))) {
    event.preventDefault()
    linkButton.click()
  } else if (event.key === 'Enter' || event.key === 'F2') {
    event.preventDefault()
    beginEdit(item.row, col)
  } else if (event.key === ' ' && col.type === 'checkbox' && canEdit(col)) {
    event.preventDefault()
    beginEdit(item.row, col)
  }
}

const editing = ref<{ key: string; col: string; initial: string } | null>(null)
const draft = ref('')
/** The texts of the edited row's cells when the edit opened, by column id. */
let openTexts = new Map<string, string>()
/** The edits emitted, by row key and column id. */
const sent = new Map<string, Map<string, DsGridEdit>>()

function emitEdit(edit: DsGridEdit): void {
  const cells = sent.get(edit.rowKey) ?? new Map<string, DsGridEdit>()
  sent.set(edit.rowKey, cells.set(edit.columnId, edit))
  emit('edit', edit)
}

function canEdit(col: DsGridColumn): boolean {
  return props.editable && col.editable !== false && col.type !== 'link'
}

/** A cell's text as an edit opens it: the host's `editText`, else the value's own text. */
function textOf(row: DsGridRow, col: DsGridColumn): string {
  const given = props.editText?.(row, col)
  if (given !== undefined) return given
  const value = row.cells[col.id] ?? null
  return Array.isArray(value)
    ? value.join(`${DGRID_LIST_SEPARATOR} `)
    : typeof value === 'number'
      ? String(value)
      : dsGridText(value, col.type)
}

/** How many rows a checkbox toggle samples for the column's words. */
const CHECKBOX_SAMPLE = 200

function beginEdit(row: DsGridRow, col: DsGridColumn): void {
  if (!canEdit(col)) return
  const value = row.cells[col.id] ?? null
  if (col.type === 'checkbox') {
    const next = !value
    // The column's words decide when the cell's own text is empty or not a
    // word `dsGridCheckboxText` knows; a known word keeps its own pair.
    const own = textOf(row, col)
    const samples = props.rows.slice(0, CHECKBOX_SAMPLE).map((r) => textOf(r, col))
    emitEdit({
      rowKey: row.key,
      columnId: col.id,
      value: next,
      text: dsGridCheckboxText(own, next, samples),
    })
    return
  }
  draft.value = textOf(row, col)
  editing.value = { key: row.key, col: col.id, initial: draft.value }
  openTexts = new Map(props.columns.map((c) => [c.id, textOf(row, c)]))
  void nextTick(() => {
    const input = scroller.value?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      '.dg__editor',
    )
    input?.focus()
    input?.select()
  })
}

/** The open edit's text holds a line break, so it edits in a textarea. */
const multiline = computed(() => /[\r\n]/.test(editing.value?.initial ?? ''))

/** The line break the cell's own text uses; a textarea's value only ever holds `\n`. */
const draftBreak = computed(() => {
  const t = editing.value?.initial ?? ''
  return t.includes('\r\n') ? '\r\n' : t.includes('\r') && !t.includes('\n') ? '\r' : '\n'
})

/** The textarea's height in lines: the draft's, from 2 to 8. */
const draftLines = computed(() => Math.min(8, Math.max(2, draft.value.split(/\r\n|\r|\n/).length)))

/**
 * Enter commits and Escape cancels, unless the key belongs to an input method:
 * during composition Enter accepts a candidate and Escape discards it.
 */
function onEditorKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
  } else if (event.key === 'Enter') {
    if (multiline.value) return onMultilineEnter(event)
    event.preventDefault()
    commitEdit()
  }
}

/** Enter commits a multi-line edit; Shift+Enter (the textarea's own) and Alt+Enter add a line. */
function onMultilineEnter(event: KeyboardEvent): void {
  if (event.shiftKey) return
  event.preventDefault()
  if (!event.altKey) {
    commitEdit()
    return
  }
  const el = event.target as HTMLTextAreaElement
  const at = el.selectionStart
  draft.value = `${draft.value.slice(0, at)}\n${draft.value.slice(el.selectionEnd)}`
  void nextTick(() => el.setSelectionRange(at + 1, at + 1))
}

function parseDraft(text: string, col: DsGridColumn): DsGridValue {
  const t = text.trim()
  if (t === '') return null
  if (col.type === 'number') {
    return dsGridFits(t, 'number') ? Number(t.replace(/,/g, '')) : t
  }
  if (col.type === 'list')
    return t
      .split(DGRID_LIST_SEPARATOR)
      .map((s) => s.trim())
      .filter(Boolean)
  return t
}

function plainBreaks(text: string): string {
  return text.replace(/\r\n|\r/g, '\n')
}

/** Emit the draft unless it is unchanged; `refocus` returns focus to the cell. */
function commitEdit(refocus = true): void {
  const e = editing.value
  if (!e) return
  const col = props.columns.find((c) => c.id === e.col)
  // A textarea's value holds `\n` only: put the cell's own line break back.
  const text = multiline.value ? draft.value.replace(/\r\n|\r|\n/g, draftBreak.value) : draft.value
  // Line breaks compare as one: a cell that mixes them is unchanged until its text is.
  const changed = plainBreaks(text) !== plainBreaks(e.initial)
  editing.value = null
  if (col && changed)
    emitEdit({
      rowKey: e.key,
      columnId: col.id,
      value: parseDraft(text, col),
      text,
    })
  if (refocus) void focusCell(e.key, e.col)
}

function cancelEdit(): void {
  const e = editing.value
  editing.value = null
  if (e) void focusCell(e.key, e.col)
}

function isEditing(row: DsGridRow, col: DsGridColumn): boolean {
  return editing.value?.key === row.key && editing.value.col === col.id
}

/**
 * Whether `row` still reads as it did when the open edit began. Another cell
 * may also have taken the value this grid sent for it, since a host can apply
 * one edit after the next has opened. A read-only column counts too, since it
 * is often the id that tells two records apart, unless such a value has landed:
 * the host may then have changed a total or an "updated" time with it.
 */
function sameRecord(row: DsGridRow, columnId: string): boolean {
  let landed = false
  let readOnlyChanged = false
  for (const col of props.columns) {
    const was = openTexts.get(col.id)
    const now = textOf(row, col)
    const same = was === undefined || now === was
    const own = sent.get(row.key)?.get(col.id)
    const holdsOwn =
      !!own && (now === own.text || String(row.cells[col.id] ?? null) === String(own.value))
    if (holdsOwn && (same || col.id !== columnId)) landed = true
    else if (same) continue
    else if (col.id !== columnId && (col.editable === false || col.type === 'link'))
      readOnlyChanged = true
    else return false
  }
  return landed || !readOnlyChanged
}

/**
 * Cancel an open edit whose target changed under it. Row keys can be
 * positions (`r12` from `dsGridFromRecords`), so after a reload the key may
 * name another record: committing then would write the draft into it. An
 * edit stays open only while its row is the same record (`sameRecord`); a
 * header, while its own text is the same.
 */
watch(
  () => [props.rows, props.columns, props.editText, props.headerText] as const,
  () => {
    const e = editing.value
    if (e) {
      const row = props.rows.find((r) => r.key === e.key)
      const col = props.columns.find((c) => c.id === e.col)
      if (!row || !col || !sameRecord(row, e.col)) dropEdit(false)
    }
    const h = headerEditing.value
    if (h) {
      const col = props.columns.find((c) => c.id === h.col)
      if (!col || (props.headerText?.(col) ?? col.label) !== h.initial) dropEdit(true)
    }
  },
)

/** Close an editor without emitting. Focus goes back to the grid when the editor held it. */
function dropEdit(header: boolean): void {
  const selector = header ? '.dg__header-editor' : '.dg__editor:not(.dg__header-editor)'
  const held = !!scroller.value?.querySelector(selector)?.matches(':focus')
  const col = headerEditing.value?.col
  if (header) headerEditing.value = null
  else editing.value = null
  if (!held) return
  if (header && col) focusHeader(col)
  else void focusActive()
}

/**
 * A date picker only for text it can hold: a date input empties a value that
 * is not a real day as `YYYY-MM-DD`, so a date with a time, or `2026-02-30`,
 * edits as text.
 */
function editorType(col: DsGridColumn): 'date' | 'text' {
  const text = editing.value?.initial ?? ''
  return col.type === 'date' && (text === '' || isCalendarDay(text)) ? 'date' : 'text'
}

function isCalendarDay(text: string): boolean {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const day = new Date(`${text}T00:00:00Z`)
  // An impossible day is invalid, or rolls over into the next month.
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text)
}

const headerEditing = ref<{ col: string; initial: string } | null>(null)
const headerDraft = ref('')
/** The sort before the first click of a double-click, which the double-click puts back. */
let sortBeforeClick: DsGridSort | null = null

function onSortClick(event: MouseEvent, col: DsGridColumn): void {
  // The second click of a double-click is the rename, not another sort step.
  if (props.editableHeader && event.detail >= 2) return
  sortBeforeClick = sort.value
  cycleSort(col)
}

function onHeaderDblclick(col: DsGridColumn): void {
  if (!props.editableHeader) return
  sort.value = sortBeforeClick
  beginHeaderEdit(col)
}

function beginHeaderEdit(col: DsGridColumn): void {
  if (!props.editableHeader) return
  headerDraft.value = props.headerText?.(col) ?? col.label
  headerEditing.value = { col: col.id, initial: headerDraft.value }
  void nextTick(() => {
    const input = head.value?.querySelector<HTMLInputElement>('.dg__header-editor')
    input?.focus()
    input?.select()
  })
}

/** Focus a column's header button; when that column is gone, the grid's tab stop. */
function focusHeader(id: string): void {
  void nextTick(() => {
    const buttons = head.value?.querySelectorAll<HTMLElement>('.dg__sort') ?? []
    const button = [...buttons].find((b) => b.dataset.col === id)
    if (button) button.focus()
    else void focusActive()
  })
}

/** Emit the header draft unless it is unchanged; `refocus` returns focus to the header. */
function commitHeaderEdit(refocus = true): void {
  const e = headerEditing.value
  if (!e) return
  headerEditing.value = null
  if (headerDraft.value !== e.initial)
    emit('editHeader', { columnId: e.col, text: headerDraft.value })
  if (refocus) focusHeader(e.col)
}

function onHeaderEditorKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) return
  if (event.key !== 'Enter' && event.key !== 'Escape') return
  event.preventDefault()
  if (event.key === 'Enter') commitHeaderEdit()
  else cancelHeaderEdit()
}

function cancelHeaderEdit(): void {
  const e = headerEditing.value
  headerEditing.value = null
  if (e) focusHeader(e.col)
}

const hintId = useId()
/** What the grid's description tells a screen reader about editing. */
const hint = computed(() =>
  [
    props.editable ? 'Enter or F2 to edit a cell, Escape to cancel.' : '',
    props.editableHeader ? 'F2 on a column header to rename it.' : '',
  ]
    .filter(Boolean)
    .join(' '),
)

/** The keys that edit a cell, for `aria-keyshortcuts`. */
function editKeys(col: DsGridColumn): string | undefined {
  if (!canEdit(col)) return undefined
  return col.type === 'checkbox' ? 'Space Enter F2' : 'Enter F2'
}

const sortedLabel = computed(() => {
  const s = sort.value
  const col = s ? props.columns.find((c) => c.id === s.column) : undefined
  return col && s ? `sorted by ${col.label} ${s.dir === 'asc' ? '↑' : '↓'}` : ''
})
const issueCount = computed(
  () => props.rows.filter((r) => r.issue || Object.keys(r.cellIssues ?? {}).length > 0).length,
)

function counted(n: number, noun: string): string {
  return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`
}

defineExpose({
  /** Scroll a row (by its position in the sorted list) into view and focus its first cell. */
  scrollToRow(n: number): void {
    const r = items.value.findIndex((i) => i.kind === 'row' && i.n === n)
    if (r < 0) return
    active.value = { r, c: 0 }
    void focusActive()
  },
})
</script>

<template>
  <div
    class="dg"
    :class="{
      'dg--wrap': wrapping,
      'dg--windowed': windowed,
      'dg--fit': fit,
      'dg--totals': totals,
    }"
    :style="{ '--ds-grid-cols': template, '--ds-grid-row-h': `${rowHeight}px` }"
  >
    <div v-if="$slots.toolbar" class="dg__toolbar"><slot name="toolbar" /></div>

    <div v-if="status !== 'success'" class="dg__state">
      <DsDataState :status="status" :error="error" @retry="emit('retry')" />
    </div>

    <div
      v-else
      :ref="scrollerRef"
      class="dg__scroll"
      role="grid"
      :aria-label="label"
      :aria-rowcount="rows.length + (totals ? 2 : 1)"
      :aria-colcount="columns.length + (rowNumbers ? 1 : 0)"
      :aria-readonly="!editable"
      :aria-describedby="hint ? hintId : undefined"
      @scroll="onScroll"
      @keydown="onKeydown"
    >
      <span v-if="hint" :id="hintId" class="dg__hint">{{ hint }}</span>
      <div :ref="headRef" class="dg__row dg__head" role="row" aria-rowindex="1">
        <div v-if="rowNumbers" class="dg__th dg__gutter" role="columnheader" aria-label="Row">
          #
        </div>
        <div
          v-for="col in columns"
          :key="col.id"
          class="dg__th"
          :class="`dg__th--${alignOf(col)}`"
          role="columnheader"
          :aria-sort="ariaSort(col)"
        >
          <input
            v-if="headerEditing?.col === col.id"
            v-model="headerDraft"
            class="dg__editor dg__header-editor"
            type="text"
            :aria-label="`Rename column ${col.label}`"
            @keydown.stop="onHeaderEditorKeydown"
            @blur="commitHeaderEdit(false)"
          />
          <button
            v-else
            type="button"
            class="dg__sort"
            :data-col="col.id"
            :disabled="col.sortable === false && !editableHeader"
            :title="
              editableHeader
                ? `${col.label} (${col.type}). Double-click or F2 to rename.`
                : `${col.label} (${col.type})`
            "
            :aria-keyshortcuts="editableHeader ? 'F2' : undefined"
            @click="onSortClick($event, col)"
            @dblclick="onHeaderDblclick(col)"
            @keydown.f2.prevent="beginHeaderEdit(col)"
          >
            <span class="dg__th-label">{{ col.label }}</span>
            <UIcon
              v-if="sort?.column === col.id"
              :name="sort.dir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
              class="size-3 flex-none text-(--ds-accent)"
            />
          </button>
          <span
            class="dg__resize"
            role="separator"
            aria-orientation="vertical"
            :aria-label="`Resize ${col.label}`"
            :aria-valuenow="widthOf(col)"
            :aria-valuemin="Math.min(DGRID_MIN_WIDTH, widthOf(col))"
            :aria-valuemax="Math.max(RESIZE_ARIA_MAX, widthOf(col))"
            :aria-valuetext="`${widthOf(col)} pixels`"
            tabindex="0"
            @pointerdown="startResize($event, col)"
            @dblclick="resetWidth(col)"
            @keydown="onResizeKeydown($event, col)"
          />
        </div>
      </div>

      <div v-if="rows.length === 0" class="dg__empty">
        <DsEmptyState icon="i-lucide-table" :title="emptyTitle" :description="emptyDescription" />
      </div>

      <template v-else>
        <div v-if="padTop" :style="{ height: `${padTop}px` }" aria-hidden="true" />
        <template v-for="{ item, r, pinned } in visible" :key="item.key">
          <div
            v-if="item.kind === 'group'"
            class="dg__group"
            :class="{ 'dg__group--summaries': item.layout }"
            role="row"
          >
            <div
              class="dg__group-lead"
              :style="
                item.layout && { gridColumn: `span ${item.layout.span + (rowNumbers ? 1 : 0)}` }
              "
              role="presentation"
            >
              <div
                class="dg__group-cell"
                role="rowheader"
                :aria-colspan="item.layout ? headingSpan(item.layout) : undefined"
              >
                <span class="dg__group-name" :title="item.layout ? item.label : undefined">
                  <slot name="group" :group="item.group" :label="item.label" :count="item.count">
                    {{ item.label }}
                  </slot>
                </span>
                {{ ' ' }}
                <span class="dg__group-count">{{ item.count }}</span>
              </div>
              <div
                v-if="item.layout?.first.summary"
                class="dg__summary-cell dg__summary-cell--shared"
                role="gridcell"
                :aria-colindex="rowNumbers ? 2 : 1"
              >
                <DsDataGridSummary
                  :name="item.layout.first.summary.name"
                  :text="summaryText(item.layout.first.summary, item.layout.first.col)"
                />
              </div>
            </div>
            <div
              v-for="{ col, summary } in item.layout?.rest"
              :key="col.id"
              class="dg__summary-cell"
              :class="`dg__summary-cell--${alignOf(col)}`"
              role="gridcell"
            >
              <DsDataGridSummary
                v-if="summary"
                :name="summary.name"
                :text="summaryText(summary, col)"
              />
            </div>
          </div>
          <div
            v-else
            class="dg__row dg__body-row"
            :class="{ 'dg__row--issue': item.row.issue, 'dg__row--pinned': pinned }"
            :style="pinned ? { top: `${headHeight + r * rowHeight}px` } : undefined"
            role="row"
            :aria-rowindex="item.n + 2"
          >
            <div v-if="rowNumbers" class="dg__gutter" role="rowheader" :title="item.row.issue">
              <UIcon
                v-if="item.row.issue"
                name="i-lucide-triangle-alert"
                class="size-3 text-(--ds-status-warning-ink)"
              />
              {{ item.n + 1 }}
            </div>
            <div
              v-for="(col, c) in columns"
              :key="col.id"
              class="dg__td"
              :class="[
                `dg__td--${alignOf(col)}`,
                { 'dg__td--issue': item.row.cellIssues?.[col.id] },
              ]"
              role="gridcell"
              :data-r="r"
              :data-c="c"
              :tabindex="isTabStop(r, c) ? 0 : -1"
              :aria-invalid="item.row.cellIssues?.[col.id] ? true : undefined"
              :aria-readonly="editable && !canEdit(col) ? true : undefined"
              :aria-keyshortcuts="editKeys(col)"
              :title="item.row.cellIssues?.[col.id]"
              @focus="onCellFocus(r, c)"
              @dblclick="isEditing(item.row, col) || beginEdit(item.row, col)"
            >
              <textarea
                v-if="isEditing(item.row, col) && multiline"
                v-model="draft"
                class="dg__editor dg__editor--multiline"
                :rows="draftLines"
                :aria-label="`Edit ${col.label}`"
                aria-keyshortcuts="Enter Shift+Enter Alt+Enter Escape"
                @keydown.stop="onEditorKeydown"
                @blur="commitEdit(false)"
              />
              <input
                v-else-if="isEditing(item.row, col)"
                v-model="draft"
                class="dg__editor"
                :type="editorType(col)"
                :inputmode="col.type === 'number' ? 'decimal' : undefined"
                :aria-label="`Edit ${col.label}`"
                @keydown.stop="onEditorKeydown"
                @blur="commitEdit(false)"
              />
              <slot
                v-else
                name="cell"
                :column="col"
                :row="item.row"
                :value="item.row.cells[col.id] ?? null"
                :grouping="grouped[col.id]"
              >
                <DsDataGridCell
                  :column="col"
                  :value="item.row.cells[col.id] ?? null"
                  :grouping="grouped[col.id]"
                  @open-link="emit('openLink', $event, item.row.key)"
                />
              </slot>
            </div>
          </div>
        </template>
        <div v-if="padBottom" :style="{ height: `${padBottom}px` }" aria-hidden="true" />
      </template>

      <div
        v-if="totals"
        class="dg__row dg__totals"
        role="row"
        aria-label="Summaries"
        :aria-rowindex="rows.length + 2"
      >
        <div v-if="rowNumbers" class="dg__gutter" role="gridcell" />
        <div
          v-for="{ col, summary } in totals"
          :key="col.id"
          class="dg__summary-cell"
          :class="`dg__summary-cell--${alignOf(col)}`"
          role="gridcell"
        >
          <DsDataGridSummary
            v-if="summary"
            :name="summary.name"
            :text="summaryText(summary, col)"
          />
        </div>
      </div>
    </div>

    <div v-if="footer && status === 'success'" class="dg__footer">
      <slot name="footer" :rows="rows.length" :windowed="windowed" :range="rowRange">
        <span>{{ counted(rows.length, 'row') }} · {{ counted(columns.length, 'column') }}</span>
        <span v-if="sortedLabel">· {{ sortedLabel }}</span>
        <span v-if="issueCount" class="dg__footer-issues">
          · {{ counted(issueCount, 'row') }} flagged
        </span>
        <span v-if="windowed" class="dg__footer-right">
          windowed · rows {{ rowRange[0] + 1 }}–{{ rowRange[1] }} mounted
        </span>
      </slot>
    </div>
  </div>
</template>

<style scoped>
.dg {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-bg-surface);
  overflow: hidden;
  font-size: 13px;
  color: var(--ds-text-primary);
}
.dg--wrap {
  --ds-grid-white-space: normal;
}
.dg--fit {
  width: fit-content;
  max-width: 100%;
}
.dg__toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--ds-border-subtle);
}
.dg__state {
  padding: 8px;
}
.dg__scroll {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  outline: none;
}
/*
 * A cell, or anything in a cell or a heading, that takes focus scrolls clear of the sticky rows.
 * Not `scroll-padding` on the scroller: the head's own controls would then scroll the rows.
 */
.dg__td,
.dg__td :deep(*) {
  /* The head has a border under its row height. */
  scroll-margin-top: calc(var(--ds-grid-row-h) + 1px);
}
.dg--totals .dg__td,
.dg--totals .dg__td :deep(*) {
  scroll-margin-bottom: var(--ds-grid-row-h);
}
/* 5px more: a link in a heading draws its focus ring outside its box. */
.dg__group-name :deep(*) {
  scroll-margin-top: calc(var(--ds-grid-row-h) + 6px);
}
.dg--totals .dg__group-name :deep(*) {
  scroll-margin-bottom: calc(var(--ds-grid-row-h) + 5px);
}
.dg__row {
  display: grid;
  grid-template-columns: var(--ds-grid-cols);
  width: max-content;
  min-width: 100%;
}
.dg__body-row {
  height: var(--ds-grid-row-h);
  border-bottom: 1px solid var(--ds-border-subtle);
}
.dg--wrap .dg__body-row {
  height: auto;
  min-height: var(--ds-grid-row-h);
}
.dg__row--pinned {
  position: absolute;
  left: 0;
  z-index: 1;
  background: var(--ds-bg-surface);
}
.dg__body-row:hover {
  background: var(--ds-bg-hover);
}
.dg__row--issue {
  background: var(--ds-status-warning-wash);
}
.dg__head {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--ds-bg-panel, var(--ds-bg-surface));
  border-bottom: 1px solid var(--ds-border);
}
.dg__th {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: var(--ds-grid-row-h);
  border-right: 1px solid var(--ds-border-subtle);
}
.dg__sort {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  border: 0;
  background: none;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.dg__th--end .dg__sort {
  flex-direction: row-reverse;
}
.dg__th--center .dg__sort {
  justify-content: center;
}
.dg__sort:disabled {
  cursor: default;
}
.dg__sort:focus-visible,
.dg__resize:focus-visible,
.dg__td:focus-visible {
  outline: var(--ds-focus-ring-width, 2px) solid var(--ds-focus-ring-color, var(--ds-accent));
  outline-offset: -2px;
}
.dg__th-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dg__resize {
  position: absolute;
  top: 0;
  right: -4px;
  z-index: 1;
  width: 8px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
}
.dg__resize:hover {
  background: linear-gradient(var(--ds-accent), var(--ds-accent)) center / 2px 100% no-repeat;
}
.dg__td {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  padding: 0 10px;
  border-right: 1px solid var(--ds-border-subtle);
  outline: none;
}
.dg--wrap .dg__td {
  align-items: flex-start;
  padding-top: 6px;
  padding-bottom: 6px;
}
.dg__td > :deep(*) {
  flex: 1;
}
.dg__td--end {
  --ds-grid-align: end;
}
.dg__td--center {
  --ds-grid-align: center;
  justify-content: center;
}
.dg__td--issue {
  box-shadow: inset 0 -2px 0 var(--ds-status-warning);
}
.dg__gutter {
  position: sticky;
  left: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  padding: 0 8px;
  background: var(--ds-bg-panel, var(--ds-bg-surface));
  border-right: 1px solid var(--ds-border);
  color: var(--ds-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dg__head .dg__gutter {
  z-index: 3;
  justify-content: center;
}
.dg__group {
  display: flex;
  height: var(--ds-grid-row-h);
  min-width: 100%;
  width: max-content;
  background: var(--ds-bg-hover);
  border-bottom: 1px solid var(--ds-border-subtle);
}
.dg__group-cell {
  position: sticky;
  left: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ds-text-secondary);
}
.dg__group-count {
  flex: none;
  color: var(--ds-text-muted);
  font-weight: 400;
}
/* With summaries the row is on the grid's own columns, so a value stays under its column. */
.dg__group--summaries {
  display: grid;
  grid-template-columns: var(--ds-grid-cols);
}
.dg__group-lead {
  display: flex;
  flex: 1;
  min-width: 0;
}
/* Pinned, the name would lie over the summaries as they scroll sideways. */
.dg__group--summaries .dg__group-cell {
  position: static;
  min-width: 0;
}
/* The margin and padding cancel out: they leave room for a link's focus ring, which this would clip. */
.dg__group--summaries .dg__group-name {
  min-width: 0;
  margin: -4px;
  padding: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dg__totals {
  position: sticky;
  bottom: 0;
  z-index: 2;
  height: var(--ds-grid-row-h);
  background: var(--ds-bg-panel, var(--ds-bg-surface));
  border-top: 1px solid var(--ds-border);
}
/* The extra pixel on the right is a body cell's border. */
.dg__summary-cell {
  display: flex;
  align-items: center;
  min-width: 0;
  padding: 0 11px 0 10px;
}
.dg__summary-cell--end,
.dg__summary-cell--shared {
  --ds-grid-align: end;
}
.dg__summary-cell--center {
  --ds-grid-align: center;
}
.dg__summary-cell--shared {
  margin-inline-start: auto;
  padding-left: 0;
}
.dg__editor {
  width: 100%;
  height: calc(var(--ds-grid-row-h) - 6px);
  padding: 0 6px;
  border: 1px solid var(--ds-accent);
  border-radius: var(--ds-radius-xs, 4px);
  background: var(--ds-bg-elevated, var(--ds-bg-surface));
  color: var(--ds-text-primary);
  font: inherit;
  outline: none;
}
.dg__editor:focus-visible {
  outline: var(--ds-focus-ring-width, 2px) solid var(--ds-focus-ring-color, var(--ds-accent));
  outline-offset: 1px;
}
.dg__editor--multiline {
  position: absolute;
  top: 3px;
  left: 4px;
  z-index: 3;
  width: calc(100% - 8px);
  height: auto;
  padding: 4px 6px;
  line-height: 1.4;
  white-space: pre-wrap;
  resize: none;
  box-shadow: var(--ds-shadow-popover);
}
.dg__header-editor {
  margin: 0 4px;
  font-size: 12px;
  font-weight: 600;
}
.dg__hint {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.dg__empty {
  position: sticky;
  left: 0;
  width: 100%;
}
.dg__footer {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 5px 10px;
  border-top: 1px solid var(--ds-border-subtle);
  color: var(--ds-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dg__footer-issues {
  color: var(--ds-status-warning-ink);
}
.dg__footer-right {
  margin-left: auto;
}
</style>
