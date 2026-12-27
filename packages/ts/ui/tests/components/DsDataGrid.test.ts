/**
 * DsDataGrid in happy-dom. happy-dom has no layout, so the windowing tests stub
 * the scroller's `clientHeight` and `scrollTop`, run `requestAnimationFrame`
 * at once, and drive a stub `ResizeObserver` by hand.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { h, nextTick, reactive } from 'vue'

import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import {
  DGRID_MIN_WIDTH,
  type DsGridColumn,
  type DsGridGroup,
  type DsGridRow,
  type DsGridSort,
  type DsGridSummary,
  type DsGridValue,
} from '../../app/utils/dataGrid'
import DsDataGrid, {
  type DsGridEdit,
  type DsGridHeaderEdit,
} from '../../app/components/DsDataGrid.vue'

const COLUMNS: DsGridColumn[] = [
  { id: 'name', label: 'Name', type: 'text' },
  { id: 'n', label: 'N', type: 'number' },
  { id: 'done', label: 'Done', type: 'checkbox' },
  { id: 'tags', label: 'Tags', type: 'list' },
  { id: 'link', label: 'Link', type: 'link' },
]

function makeRows(count: number): DsGridRow[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `r${i}`,
    cells: {
      name: `row ${i}`,
      n: i,
      done: i % 2 === 0,
      tags: ['a', 'b'],
      link: { label: `L${i}`, target: `T${i}` },
    },
  }))
}

interface Props {
  columns: DsGridColumn[]
  rows: DsGridRow[]
  sort: DsGridSort | null
  widths: Record<string, number>
  [key: string]: unknown
}

interface Grid {
  host: HTMLElement
  props: Props
  edits: DsGridEdit[]
  headerEdits: DsGridHeaderEdit[]
  links: [unknown, string][]
  retries: number
  sorts: (DsGridSort | null)[]
  widthUpdates: Record<string, number>[]
  exposed: { scrollToRow(n: number): void } | null
  unmount(): void
}

let mounted: MountedComponent | null = null

function mount(extra: Record<string, unknown> = {}): Grid {
  const grid: Grid = {
    host: null as never,
    props: null as never,
    edits: [],
    headerEdits: [],
    links: [],
    retries: 0,
    sorts: [],
    widthUpdates: [],
    exposed: null,
    unmount: () => {},
  }
  const props: Props = reactive({
    columns: COLUMNS,
    rows: makeRows(3),
    sort: null,
    widths: {},
    ...extra,
    'onUpdate:sort': (s: DsGridSort | null) => {
      grid.sorts.push(s)
      props.sort = s
    },
    'onUpdate:widths': (w: Record<string, number>) => {
      grid.widthUpdates.push(w)
      props.widths = w
    },
    onEdit: (e: DsGridEdit) => grid.edits.push(e),
    onEditHeader: (e: DsGridHeaderEdit) => grid.headerEdits.push(e),
    onOpenLink: (link: unknown, key: string) => grid.links.push([link, key]),
    onRetry: () => grid.retries++,
    ref: (el: unknown) => {
      grid.exposed = el as Grid['exposed']
    },
  }) as Props
  mounted = mountComponent(DsDataGrid, props)
  grid.host = mounted.host
  grid.props = props
  grid.unmount = mounted.unmount
  return grid
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
})

function keydown(target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

const $ = (g: Grid, sel: string) => g.host.querySelector<HTMLElement>(sel)
const $$ = (g: Grid, sel: string) => [...g.host.querySelectorAll<HTMLElement>(sel)]
const cell = (g: Grid, r: number, c: number) => $(g, `[data-r="${r}"][data-c="${c}"]`)!
const header = (g: Grid, label: string) =>
  $$(g, '[role="columnheader"]').find(
    (h) => h.querySelector('.dg__th-label')?.textContent?.trim() === label,
  )!
const names = (g: Grid) =>
  $$(g, '.dg__body-row').map((r) => r.querySelector('[data-c="0"]')!.textContent!.trim())
const focused = () => document.activeElement as HTMLElement | null
const at = () => {
  const el = focused()
  return el ? [Number(el.dataset.r), Number(el.dataset.c)] : null
}

async function focusCell(g: Grid, r: number, c: number): Promise<HTMLElement> {
  const el = cell(g, r, c)
  el.focus()
  await nextTick()
  return el
}

async function press(key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = keydown(focused()!, key, init)
  await nextTick()
  await nextTick()
  return event
}

describe('sort', () => {
  test('a header click cycles asc, desc, none and sets aria-sort', async () => {
    const g = mount({ rows: makeRows(3) })
    const button = () => header(g, 'N').querySelector('button')!
    expect(header(g, 'N').getAttribute('aria-sort')).toBe('none')

    button().click()
    await nextTick()
    expect(g.sorts.at(-1)).toEqual({ column: 'n', dir: 'asc' })
    expect(header(g, 'N').getAttribute('aria-sort')).toBe('ascending')
    expect(names(g)).toEqual(['row 0', 'row 1', 'row 2'])

    button().click()
    await nextTick()
    expect(g.sorts.at(-1)).toEqual({ column: 'n', dir: 'desc' })
    expect(header(g, 'N').getAttribute('aria-sort')).toBe('descending')
    expect(names(g)).toEqual(['row 2', 'row 1', 'row 0'])

    button().click()
    await nextTick()
    expect(g.sorts.at(-1)).toBeNull()
    expect(header(g, 'N').getAttribute('aria-sort')).toBe('none')
    expect(names(g)).toEqual(['row 0', 'row 1', 'row 2'])
  })

  test('another column starts at asc', async () => {
    const g = mount({ sort: { column: 'n', dir: 'desc' } })
    header(g, 'Name').querySelector('button')!.click()
    await nextTick()
    expect(g.sorts).toEqual([{ column: 'name', dir: 'asc' }])
    expect(header(g, 'N').getAttribute('aria-sort')).toBe('none')
  })

  test('a column with sortable false has a disabled button and never sorts', async () => {
    const columns = [{ ...COLUMNS[0]!, sortable: false }, COLUMNS[1]!]
    const g = mount({ columns })
    const button = header(g, 'Name').querySelector('button')!
    expect(button.disabled).toBe(true)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(g.sorts).toEqual([])
  })
})

describe('widths', () => {
  const template = (g: Grid) => $(g, '.dg')!.style.getPropertyValue('--ds-grid-cols')

  test('the widths model wins, then col.width, then the fitted width, then the type default', () => {
    const columns: DsGridColumn[] = [
      { id: 'a', label: 'A', type: 'text', width: 150 },
      { id: 'b', label: 'B', type: 'text', width: 150 },
      { id: 'c', label: 'Cee', type: 'text' },
      { id: 'd', label: 'D', type: 'checkbox' },
    ]
    const rows = [{ key: 'x', cells: { a: 'a', b: 'b', c: 'twelve chars', d: true } }]
    const g = mount({ columns, rows, widths: { a: 99 } })
    // c: 12 characters at 8 px plus 24; d: checkbox keeps its type width.
    expect(template(g)).toBe('99px 150px 120px 76px')
  })

  test('row numbers add a gutter sized to the row count', () => {
    const g = mount({ rows: makeRows(3), rowNumbers: true, widths: { name: 100 } })
    expect(template(g).startsWith('38px 100px')).toBe(true)
    expect($$(g, '.dg__body-row .dg__gutter').map((e) => e.textContent!.trim())).toEqual([
      '1',
      '2',
      '3',
    ])
  })

  test('a pointer drag resizes, clamped at DGRID_MIN_WIDTH, until pointerup', async () => {
    const g = mount({ widths: { name: 200 } })
    const handle = $(g, '[aria-label="Resize Name"]')!
    handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, bubbles: true }))
    handle.dispatchEvent(new PointerEvent('pointermove', { clientX: 150 }))
    expect(g.widthUpdates.at(-1)).toEqual({ name: 250 })
    handle.dispatchEvent(new PointerEvent('pointermove', { clientX: -500 }))
    expect(g.widthUpdates.at(-1)).toEqual({ name: DGRID_MIN_WIDTH })
    handle.dispatchEvent(new PointerEvent('pointerup', {}))
    const count = g.widthUpdates.length
    handle.dispatchEvent(new PointerEvent('pointermove', { clientX: 400 }))
    expect(g.widthUpdates.length).toBe(count)
    await nextTick()
    expect(handle.getAttribute('aria-valuenow')).toBe(String(DGRID_MIN_WIDTH))
  })

  test('a resize handle reads its width within its minimum and maximum', () => {
    const g = mount({ widths: { name: 250, n: 4000, done: 20 } })
    for (const [label, width] of [
      ['Name', 250],
      ['N', 4000],
      ['Done', 20],
    ] as [string, number][]) {
      const handle = $(g, `[aria-label="Resize ${label}"]`)!
      expect(handle.getAttribute('aria-valuenow')).toBe(String(width))
      expect(handle.getAttribute('aria-valuetext')).toBe(`${width} pixels`)
      expect(Number(handle.getAttribute('aria-valuemin'))).toBeLessThanOrEqual(width)
      expect(Number(handle.getAttribute('aria-valuemax'))).toBeGreaterThanOrEqual(width)
    }
  })

  test('pointercancel ends a drag', () => {
    const g = mount({ widths: { name: 200 } })
    const handle = $(g, '[aria-label="Resize Name"]')!
    handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: 0 }))
    handle.dispatchEvent(new PointerEvent('pointercancel', {}))
    handle.dispatchEvent(new PointerEvent('pointermove', { clientX: 40 }))
    expect(g.widthUpdates).toEqual([])
  })

  test('arrow keys on a handle resize by 16, clamped; double-click resets', async () => {
    const g = mount({ widths: { name: 200, n: 70 } })
    const handle = $(g, '[aria-label="Resize Name"]')!
    keydown(handle, 'ArrowRight')
    expect(g.widthUpdates.at(-1)).toEqual({ name: 216, n: 70 })
    await nextTick()
    keydown(handle, 'ArrowLeft')
    await nextTick()
    keydown(handle, 'ArrowLeft')
    await nextTick()
    expect(g.widthUpdates.at(-1)).toEqual({ name: 184, n: 70 })
    keydown($(g, '[aria-label="Resize N"]')!, 'ArrowLeft')
    expect(g.widthUpdates.at(-1)).toEqual({ name: 184, n: DGRID_MIN_WIDTH })
    await nextTick()
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(g.widthUpdates.at(-1)).toEqual({ n: DGRID_MIN_WIDTH })
  })
})

describe('keyboard', () => {
  test('one cell is the tab stop', () => {
    const g = mount()
    const stops = $$(g, '[role="gridcell"][tabindex="0"]')
    expect(stops.map((e) => [Number(e.dataset.r), Number(e.dataset.c)])).toEqual([[0, 0]])
  })

  test('arrows, Home and End move the active cell', async () => {
    const g = mount({ rows: makeRows(5) })
    await focusCell(g, 0, 0)
    await press('ArrowDown')
    expect(at()).toEqual([1, 0])
    await press('ArrowRight')
    expect(at()).toEqual([1, 1])
    await press('End')
    expect(at()).toEqual([1, 4])
    await press('ArrowRight')
    expect(at()).toEqual([1, 4])
    await press('Home')
    expect(at()).toEqual([1, 0])
    await press('ArrowLeft')
    expect(at()).toEqual([1, 0])
    await press('ArrowUp')
    await press('ArrowUp')
    expect(at()).toEqual([0, 0])
    const stops = $$(g, '[role="gridcell"][tabindex="0"]')
    expect(stops.length === 1 && stops[0] === cell(g, 0, 0)).toBe(true)
  })

  test('Ctrl+Home and Ctrl+End go to the first and last cell; Meta works too', async () => {
    const g = mount({ rows: makeRows(5) })
    await focusCell(g, 2, 2)
    await press('End', { ctrlKey: true })
    expect(at()).toEqual([4, 4])
    await press('Home', { metaKey: true })
    expect(at()).toEqual([0, 0])
  })

  test('PageDown and PageUp move a viewport less one row, clamped', async () => {
    // Viewport 600 / row 30 = 20 rows; a page is 19.
    const g = mount({ rows: makeRows(50) })
    await focusCell(g, 0, 1)
    await press('PageDown')
    expect(at()).toEqual([19, 1])
    await press('PageDown')
    await press('PageDown')
    expect(at()).toEqual([49, 1])
    await press('PageUp')
    expect(at()).toEqual([30, 1])
  })

  test('moves skip group header rows', async () => {
    const rows = makeRows(4).map((r, i) => ({ ...r, group: i < 2 ? 'g1' : 'g2' }))
    const g = mount({ rows })
    // Items: [g1, r0, r1, g2, r2, r3]
    expect(cell(g, 1, 0).getAttribute('tabindex')).toBe('0')
    await focusCell(g, 2, 0)
    await press('ArrowDown')
    expect(at()).toEqual([4, 0])
    await press('ArrowUp')
    expect(at()).toEqual([2, 0])
    await press('Home', { ctrlKey: true })
    expect(at()).toEqual([1, 0])
    await press('ArrowUp')
    expect(at()).toEqual([1, 0])
  })

  test('PageUp less than a page below a leading group header lands on the first row', async () => {
    const rows = makeRows(6).map((r, i) => ({ ...r, group: i < 3 ? 'g1' : 'g2' }))
    const g = mount({ rows })
    // Items: [g1, r0, r1, r2, g2, r3, r4, r5]
    await focusCell(g, 3, 0)
    expect((await press('PageUp')).defaultPrevented).toBe(true)
    expect(at()).toEqual([1, 0])
  })

  test('arrows move from the cell holding focus when focus is on a link inside it', async () => {
    mounted = mountComponent(
      DsDataGrid,
      { columns: COLUMNS, rows: makeRows(10), sort: null, widths: {} },
      {
        cell: ((p: { column: DsGridColumn; row: DsGridRow }) =>
          p.column.id === 'link'
            ? h('a', { href: `#${p.row.key}` }, p.row.key)
            : null) as () => unknown,
      },
    )
    const host = mounted.host
    host.querySelector<HTMLElement>('[data-r="0"][data-c="0"]')!.focus()
    await nextTick()
    // Tab reaches the anchors: focus the one in row 6.
    host.querySelector<HTMLElement>('[data-r="6"][data-c="4"] a')!.focus()
    await nextTick()

    await press('ArrowDown')

    expect(at()).toEqual([7, 4])
  })

  test('Enter on a link cell opens the link', async () => {
    const g = mount({ editable: true, rows: makeRows(3) })
    await focusCell(g, 1, 4)

    expect((await press('Enter')).defaultPrevented).toBe(true)

    expect(g.links).toEqual([[{ label: 'L1', target: 'T1' }, 'r1']])
    expect($(g, '.dg__editor')).toBeNull()
  })

  test('Enter opens nothing on a cell that does not show a link', async () => {
    // An object in a checkbox column draws as mistyped text, not a link.
    const rows = makeRows(3).map((r) => ({
      ...r,
      cells: { ...r.cells, done: { label: 'odd', target: 'X' } },
    }))
    const g = mount({ rows })
    await focusCell(g, 1, 2)

    await press('Enter')
    expect(g.links).toEqual([])
  })

  test('Enter opens nothing when a #cell slot replaces the link', async () => {
    const links: unknown[] = []
    mounted = mountComponent(
      DsDataGrid,
      {
        columns: COLUMNS,
        rows: makeRows(3),
        sort: null,
        widths: {},
        onOpenLink: (link: unknown) => links.push(link),
      },
      {
        cell: ((p: { column: DsGridColumn; row: DsGridRow }) =>
          p.column.id === 'link'
            ? h('a', { href: `#${p.row.key}` }, p.row.key)
            : null) as () => unknown,
      },
    )
    mounted.host.querySelector<HTMLElement>('[data-r="1"][data-c="4"]')!.focus()
    await nextTick()

    await press('Enter')
    expect(links).toEqual([])
  })

  test('PageUp past a leading group header lands on the first row', async () => {
    const rows = makeRows(30).map((r) => ({ ...r, group: 'g1' }))
    const g = mount({ rows })
    // Items: [g1, r0..r29]; a page is 19, so 10 − 19 clamps onto the header.
    await focusCell(g, 10, 0)
    await press('PageUp')
    expect(at()).toEqual([1, 0])
  })

  test('keys from header buttons and resize handles leave the grid alone', async () => {
    const g = mount({ rows: makeRows(5) })
    await focusCell(g, 1, 1)
    const sort = header(g, 'Name').querySelector('button')!
    for (const key of ['ArrowDown', 'End', 'Home', 'PageDown', 'Enter']) {
      expect(keydown(sort, key).defaultPrevented).toBe(false)
    }
    const handle = $(g, '[aria-label="Resize Name"]')!
    keydown(handle, 'ArrowDown')
    keydown(handle, 'Home')
    await nextTick()
    expect(cell(g, 1, 1).getAttribute('tabindex')).toBe('0')
    expect(g.edits).toEqual([])
  })

  test('Enter on a link inside a cell does not start an edit', async () => {
    const g = mount({ editable: true, rows: makeRows(2) })
    await focusCell(g, 0, 4)
    const link = cell(g, 0, 4).querySelector('button')!
    keydown(link, 'Enter')
    await nextTick()
    expect($(g, '.dg__editor')).toBeNull()
  })
})

describe('keys the browser owns', () => {
  test('Alt, Ctrl and Meta arrows and paging are left alone', async () => {
    const g = mount()
    await focusCell(g, 1, 1)
    for (const [key, init] of [
      ['ArrowLeft', { altKey: true }],
      ['ArrowLeft', { metaKey: true }],
      ['ArrowRight', { ctrlKey: true }],
      ['PageDown', { ctrlKey: true }],
      ['Home', { altKey: true }],
    ] as [string, KeyboardEventInit][]) {
      expect((await press(key, init)).defaultPrevented).toBe(false)
      expect(at()).toEqual([1, 1])
    }
  })

  test('Alt+Left on a resize handle does not resize', () => {
    const g = mount({ widths: { name: 200 } })
    const handle = $(g, '[aria-label="Resize Name"]')!
    expect(keydown(handle, 'ArrowLeft', { altKey: true }).defaultPrevented).toBe(false)
    expect(g.widthUpdates).toEqual([])
  })
})

describe('editing', () => {
  async function startEdit(g: Grid, r: number, c: number, key = 'Enter') {
    await focusCell(g, r, c)
    await press(key)
    return $(g, '.dg__editor') as HTMLInputElement
  }
  async function type(input: HTMLInputElement, text: string) {
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }

  test('Enter edits, Enter commits the typed value and refocuses the cell', async () => {
    const g = mount({ editable: true })
    const input = await startEdit(g, 1, 0)
    expect(input.value).toBe('row 1')
    expect(input.getAttribute('aria-label')).toBe('Edit Name')
    await type(input, 'renamed')
    keydown(input, 'Enter')
    await nextTick()
    await nextTick()
    expect(g.edits).toEqual([{ rowKey: 'r1', columnId: 'name', value: 'renamed', text: 'renamed' }])
    expect($(g, '.dg__editor')).toBeNull()
    expect(at()).toEqual([1, 0])
  })

  test('F2 and double-click start an edit too', async () => {
    const g = mount({ editable: true })
    expect(await startEdit(g, 0, 1, 'F2')).not.toBeNull()
    keydown($(g, '.dg__editor')!, 'Escape')
    await nextTick()
    cell(g, 2, 0).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await nextTick()
    expect(($(g, '.dg__editor') as HTMLInputElement).value).toBe('row 2')
  })

  test('Escape cancels without an edit', async () => {
    const g = mount({ editable: true })
    const input = await startEdit(g, 0, 0)
    await type(input, 'nope')
    keydown(input, 'Escape')
    await nextTick()
    expect(g.edits).toEqual([])
    expect($(g, '.dg__editor')).toBeNull()
  })

  test('blur commits', async () => {
    const g = mount({ editable: true })
    const input = await startEdit(g, 0, 1)
    await type(input, '42')
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(g.edits).toEqual([{ rowKey: 'r0', columnId: 'n', value: 42, text: '42' }])
  })

  test('keys typed in the editor do not move the grid', async () => {
    const g = mount({ editable: true })
    const input = await startEdit(g, 1, 0)
    expect(keydown(input, 'ArrowDown').defaultPrevented).toBe(false)
    expect(keydown(input, 'Home').defaultPrevented).toBe(false)
    expect($(g, '.dg__editor') === input).toBe(true)
  })

  test('an unchanged draft commits nothing', async () => {
    const g = mount({ editable: true })
    const input = await startEdit(g, 0, 0)
    keydown(input, 'Enter')
    await nextTick()
    expect(g.edits).toEqual([])
  })

  test('a list item holding a comma survives an edit with no change', async () => {
    const rows = [{ key: 'p', cells: { tags: ['Smith, John', 'Doe, Jane'] } }]
    const g = mount({ editable: true, rows })
    const input = await startEdit(g, 0, 3)
    expect(input.value).toBe('Smith, John; Doe, Jane')
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(g.edits).toEqual([])
  })

  test('Space toggles a checkbox at once, with no editor', async () => {
    const g = mount({ editable: true })
    await focusCell(g, 0, 2)
    const event = await press(' ')
    expect(event.defaultPrevented).toBe(true)
    expect(g.edits).toEqual([{ rowKey: 'r0', columnId: 'done', value: false, text: 'false' }])
    expect($(g, '.dg__editor')).toBeNull()
  })

  test('Space on a non-checkbox cell does nothing', async () => {
    const g = mount({ editable: true })
    await focusCell(g, 0, 0)
    expect((await press(' ')).defaultPrevented).toBe(false)
    expect(g.edits).toEqual([])
  })

  describe('parseDraft', () => {
    async function commit(c: number, text: string) {
      const g = mount({ editable: true })
      const input = await startEdit(g, 0, c)
      await type(input, text)
      keydown(input, 'Enter')
      await nextTick()
      const value = g.edits.at(-1)?.value
      g.unmount()
      mounted = null
      return value
    }

    test('numbers parse; 1,5 and 0x10 stay text; grouping commas drop', async () => {
      expect(await commit(1, ' 1,234.5 ')).toBe(1234.5)
      expect(await commit(1, '1,5')).toBe('1,5')
      expect(await commit(1, '0x10')).toBe('0x10')
      expect(await commit(1, 'E1')).toBe('E1')
    })

    test('lists split on the list separator', async () => {
      expect(await commit(3, 'a; b ;; c')).toEqual(['a', 'b', 'c'])
      expect(await commit(3, 'Smith, John')).toEqual(['Smith, John'])
    })

    test('blank becomes null; text is trimmed', async () => {
      expect(await commit(0, '   ')).toBeNull()
      expect(await commit(0, '  hi  ')).toBe('hi')
    })
  })

  describe('canEdit', () => {
    test('link columns are read-only', async () => {
      const g = mount({ editable: true })
      expect(cell(g, 0, 4).getAttribute('aria-readonly')).toBe('true')
      expect(cell(g, 0, 0).getAttribute('aria-readonly')).toBeNull()
      expect(await startEdit(g, 0, 4)).toBeNull()
    })

    test('editable false: nothing edits, Space does not toggle, the grid is aria-readonly', async () => {
      const g = mount()
      expect($(g, '[role="grid"]')!.getAttribute('aria-readonly')).toBe('true')
      expect(cell(g, 0, 0).getAttribute('aria-readonly')).toBeNull()
      expect(await startEdit(g, 0, 0)).toBeNull()
      await focusCell(g, 0, 2)
      await press(' ')
      cell(g, 0, 0).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
      expect(g.edits).toEqual([])
    })

    test('col.editable false leaves that column read-only', async () => {
      const columns = [{ ...COLUMNS[0]!, editable: false }, COLUMNS[1]!]
      const g = mount({ editable: true, columns })
      expect(cell(g, 0, 0).getAttribute('aria-readonly')).toBe('true')
      expect(await startEdit(g, 0, 0)).toBeNull()
      expect(await startEdit(g, 0, 1)).not.toBeNull()
    })
  })

  describe('text and editText', () => {
    test('text is the draft as typed, untrimmed; value is parsed', async () => {
      const g = mount({ editable: true })
      const input = await startEdit(g, 0, 1)
      await type(input, ' 1.50 ')
      keydown(input, 'Enter')
      await nextTick()
      expect(g.edits).toEqual([{ rowKey: 'r0', columnId: 'n', value: 1.5, text: ' 1.50 ' }])
    })

    test('editText opens the edit with the host text, and an unchanged draft still commits nothing', async () => {
      const rows = [{ key: 'r0', cells: { n: 1969 } }]
      const columns = [COLUMNS[1]!]
      const editText = (row: { key: string }, col: { id: string }) => `${row.key}:${col.id}`
      const g = mount({ editable: true, rows, columns, editText })
      const input = await startEdit(g, 0, 0)
      expect(input.value).toBe('r0:n')
      keydown(input, 'Enter')
      await nextTick()
      expect(g.edits).toEqual([])
    })

    test('an editText of undefined falls back to the value text', async () => {
      const g = mount({ editable: true, editText: () => undefined })
      expect((await startEdit(g, 1, 0)).value).toBe('row 1')
    })

    test('a date with a time edits as text, a plain date with the picker', async () => {
      const columns = [{ id: 'd', label: 'D', type: 'date' as const }]
      const rows = [
        { key: 'a', cells: { d: '2024-01-05' } },
        { key: 'b', cells: { d: '2024-01-05T10:00' } },
      ]
      const g = mount({ editable: true, rows, columns })
      expect((await startEdit(g, 0, 0)).type).toBe('date')
      keydown($(g, '.dg__editor')!, 'Escape')
      await nextTick()
      expect((await startEdit(g, 1, 0)).type).toBe('text')
    })

    test('a checkbox toggle writes the cell own words', async () => {
      const columns = [{ id: 'f', label: 'F', type: 'checkbox' as const }]
      const raw: Record<string, string> = { a: 'Yes', b: '', c: 'yes' }
      const rows = Object.keys(raw).map((key) => ({
        key,
        cells: { f: raw[key] === '' ? null : true },
      }))
      const editText = (row: { key: string }) => raw[row.key]
      const g = mount({ editable: true, rows, columns, editText })
      await focusCell(g, 0, 0)
      await press(' ')
      await focusCell(g, 1, 0)
      await press(' ')
      expect(g.edits).toEqual([
        { rowKey: 'a', columnId: 'f', value: false, text: 'No' },
        { rowKey: 'b', columnId: 'f', value: true, text: 'Yes' },
      ])
    })
  })

  describe('header editing', () => {
    const sortButton = (g: Grid, label: string) =>
      header(g, label).querySelector<HTMLButtonElement>('.dg__sort')!
    const headerInput = (g: Grid) => $(g, '.dg__header-editor') as HTMLInputElement | null

    test('off by default: F2 and double-click on a header do nothing', async () => {
      const g = mount({ editable: true })
      keydown(sortButton(g, 'Name'), 'F2')
      sortButton(g, 'Name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await nextTick()
      expect(headerInput(g)).toBeNull()
    })

    test('F2 opens the header editor; Enter commits as typed and refocuses the header', async () => {
      const g = mount({ editableHeader: true })
      sortButton(g, 'Name').focus()
      keydown(sortButton(g, 'Name'), 'F2')
      await nextTick()
      const input = headerInput(g)!
      expect(input.value).toBe('Name')
      expect(input.getAttribute('aria-label')).toBe('Rename column Name')
      expect(document.activeElement).toBe(input)
      await type(input, ' Full name')
      keydown(input, 'Enter')
      await nextTick()
      await nextTick()
      expect(g.headerEdits).toEqual([{ columnId: 'name', text: ' Full name' }])
      expect(headerInput(g)).toBeNull()
      expect(document.activeElement).toBe(sortButton(g, 'Name'))
      expect(g.sorts).toEqual([])
    })

    test('headerText opens the edit with the host text', async () => {
      const g = mount({ editableHeader: true, headerText: (c: { id: string }) => `raw ${c.id}` })
      keydown(sortButton(g, 'N'), 'F2')
      await nextTick()
      expect(headerInput(g)!.value).toBe('raw n')
    })

    test('Escape cancels and blur commits; an unchanged draft commits nothing', async () => {
      const g = mount({ editableHeader: true })
      keydown(sortButton(g, 'Name'), 'F2')
      await nextTick()
      await type(headerInput(g)!, 'nope')
      keydown(headerInput(g)!, 'Escape')
      await nextTick()
      expect(headerInput(g)).toBeNull()
      keydown(sortButton(g, 'Name'), 'F2')
      await nextTick()
      headerInput(g)!.dispatchEvent(new Event('blur'))
      await nextTick()
      expect(g.headerEdits).toEqual([])
      keydown(sortButton(g, 'Name'), 'F2')
      await nextTick()
      await type(headerInput(g)!, 'Who')
      headerInput(g)!.dispatchEvent(new Event('blur'))
      await nextTick()
      expect(g.headerEdits).toEqual([{ columnId: 'name', text: 'Who' }])
    })

    test('a double-click renames and leaves the sort as it was', async () => {
      const g = mount({ editableHeader: true })
      const button = sortButton(g, 'Name')
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      await nextTick()
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
      button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
      await nextTick()
      expect(headerInput(g)).not.toBeNull()
      expect(g.props.sort).toBeNull()
    })

    test('a single click still sorts', async () => {
      const g = mount({ editableHeader: true })
      sortButton(g, 'Name').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      await nextTick()
      expect(g.props.sort).toEqual({ column: 'name', dir: 'asc' })
    })
  })
})

describe('windowing', () => {
  type Observed = { cb: ResizeObserverCallback; targets: Set<Element> }
  let observers: Observed[] = []
  const saved = {
    RO: globalThis.ResizeObserver,
    raf: globalThis.requestAnimationFrame,
  }

  beforeEach(() => {
    observers = []
    globalThis.ResizeObserver = class {
      private o: Observed
      constructor(cb: ResizeObserverCallback) {
        this.o = { cb, targets: new Set() }
        observers.push(this.o)
      }
      observe(el: Element) {
        this.o.targets.add(el)
      }
      unobserve(el: Element) {
        this.o.targets.delete(el)
      }
      disconnect() {
        this.o.targets.clear()
      }
    } as unknown as typeof ResizeObserver
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 0
    }) as typeof requestAnimationFrame
  })
  afterEach(() => {
    globalThis.ResizeObserver = saved.RO
    globalThis.requestAnimationFrame = saved.raf
  })

  /** Give the scroller a height and a settable scrollTop. */
  function layout(g: Grid, clientHeight = 600): HTMLElement {
    const el = $(g, '.dg__scroll')!
    let top = 0
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => (top = v),
    })
    return el
  }
  async function scrollTo(el: HTMLElement, top: number) {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
    await nextTick()
  }
  const resize = () => {
    for (const o of observers) o.cb([], o as never)
  }
  const mountedRange = (g: Grid) => {
    const rs = $$(g, '.dg__body-row [data-c="0"]').map((e) => Number(e.dataset.r))
    return [rs[0], rs.at(-1)! + 1]
  }
  const spacers = (g: Grid) =>
    $$(g, '.dg__scroll > [aria-hidden="true"]').map((e) => e.style.height)

  test('below virtualizeAt every row mounts', () => {
    const g = mount({ rows: makeRows(199) })
    expect($$(g, '.dg__body-row').length).toBe(199)
    expect($(g, '.dg--windowed')).toBeNull()
    expect(spacers(g)).toEqual([])
  })

  test('fewer rows after a scroll still show the last ones', async () => {
    const g = mount({ rows: makeRows(10_000) })
    await scrollTo(layout(g), 270_000)
    g.props.rows = makeRows(300)
    await nextTick()
    expect(mountedRange(g)[1]).toBe(300)
    expect(spacers(g)).toEqual([`${mountedRange(g)[0]! * 30}px`])
  })

  test('a reload that hides a scrolled grid shows its first rows again', async () => {
    const g = mount({ rows: makeRows(1000) })
    await scrollTo(layout(g), 15_000)
    g.props.status = 'pending'
    await nextTick()
    g.props.status = 'success'
    await nextTick()
    await nextTick()
    expect(mountedRange(g)[0]).toBe(0)
  })

  test('the footer range counts rows, not group headers', async () => {
    const rows = makeRows(200).map((r, i) => ({ ...r, group: `g${Math.floor(i / 2)}` }))
    const g = mount({ rows })
    await scrollTo(layout(g), 9000)
    const shown = $$(g, '.dg__body-row').map((e) => Number(e.getAttribute('aria-rowindex')) - 1)
    expect($(g, '.dg__footer-right')!.textContent).toContain(`rows ${shown[0]}–${shown.at(-1)} `)
    expect(shown.at(-1)).toBe(200)
  })

  test('at virtualizeAt rows window, with spacers for the rest', async () => {
    const g = mount({ rows: makeRows(300) })
    expect($(g, '.dg--windowed')).not.toBeNull()
    // Viewport 600 at 30 px: 20 rows plus 8 overscan.
    expect(mountedRange(g)).toEqual([0, 28])
    expect(spacers(g)).toEqual([`${272 * 30}px`])
    expect($(g, '.dg__footer')!.textContent).toContain('windowed · rows 1–28 mounted')

    const el = layout(g)
    await scrollTo(el, 3030)
    // top = 3030 − 30 (head) = 3000 → row 100; less 8 overscan; end ceil(3600/30)+8.
    expect(mountedRange(g)).toEqual([92, 128])
    expect(spacers(g)).toEqual([`${92 * 30}px`, `${172 * 30}px`])
  })

  test('the pinned bottom row never covers the cell the keyboard moves to', async () => {
    const summaries = { n: { name: 'Sum', value: 1 } }
    const g = mount({ rows: makeRows(300), summaries })
    const el = layout(g)
    cell(g, 18, 0).focus()
    keydown(cell(g, 18, 0), 'ArrowDown')
    await nextTick()
    // Row 19 ends at 30 (head) + 20 × 30 = 630; 600 less the bottom row's 30 is in view.
    expect(el.scrollTop).toBe(60)
    // A page is the 20 rows in view, less the head and the bottom row.
    keydown(cell(g, 19, 0), 'PageDown')
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(cell(g, 37, 0))
    await scrollTo(el, 6000)
    expect($(g, '.dg__totals .dgs')!.title).toBe('Sum 1')
  })

  test('virtualizeAt and rowHeight are props', () => {
    const g = mount({ rows: makeRows(20), virtualizeAt: 10, rowHeight: 60 })
    expect(mountedRange(g)).toEqual([0, 18])
  })

  test('a viewport change from the ResizeObserver widens the range', async () => {
    const g = mount({ rows: makeRows(300) })
    layout(g, 1200)
    resize()
    await nextTick()
    expect(mountedRange(g)).toEqual([0, 48])
  })

  test('a grid that mounts pending observes its scroller once it shows', async () => {
    const g = mount({ rows: makeRows(300), status: 'pending' })
    g.props.status = 'success'
    await nextTick()
    await nextTick()
    const el = layout(g, 1200)
    expect(observers.some((o) => o.targets.has(el))).toBe(true)
    resize()
    await nextTick()
    expect(mountedRange(g)).toEqual([0, 48])
  })

  test('after an error, the new scroller is observed and the old one dropped', async () => {
    const g = mount({ rows: makeRows(300), status: 'success' })
    const first = $(g, '.dg__scroll')!
    g.props.status = 'error'
    await nextTick()
    g.props.status = 'success'
    await nextTick()
    await nextTick()
    const second = $(g, '.dg__scroll')!
    // Booleans: matchers that deep-compare or print a DOM node are very slow in happy-dom.
    expect(second === first).toBe(false)
    const targets = observers.flatMap((o) => [...o.targets])
    expect(targets.includes(second)).toBe(true)
    expect(targets.includes(first)).toBe(false)
  })

  test('with the active row scrolled out, the first mounted row is the tab stop', async () => {
    const g = mount({ rows: makeRows(300) })
    const el = layout(g)
    await scrollTo(el, 3030)
    const stops = $$(g, '[role="gridcell"][tabindex="0"]')
    expect(stops.map((e) => [Number(e.dataset.r), Number(e.dataset.c)])).toEqual([[92, 0]])
  })

  test('the tab stop keeps the active column when it falls back', async () => {
    const g = mount({ rows: makeRows(300) })
    const el = layout(g)
    await focusCell(g, 1, 3)
    await scrollTo(el, 3030)
    const stops = $$(g, '[role="gridcell"][tabindex="0"]')
    expect(stops.map((e) => [Number(e.dataset.r), Number(e.dataset.c)])).toEqual([[92, 3]])
  })

  test('scrollToRow scrolls just enough and focuses the row', async () => {
    const g = mount({ rows: makeRows(300) })
    const el = layout(g)
    g.exposed!.scrollToRow(150)
    await nextTick()
    await nextTick()
    // Row 150 ends at 30 + 151 × 30 = 4560; less a 600 viewport.
    expect(el.scrollTop).toBe(3960)
    expect(at()).toEqual([150, 0])
    g.exposed!.scrollToRow(10)
    await nextTick()
    await nextTick()
    // Row 10 starts at 300 below the head.
    expect(el.scrollTop).toBe(300)
    expect(at()).toEqual([10, 0])
    g.exposed!.scrollToRow(9999)
    expect(el.scrollTop).toBe(300)
  })

  test('arrow keys scroll the active row into view', async () => {
    const g = mount({ rows: makeRows(300) })
    const el = layout(g)
    await focusCell(g, 0, 0)
    await press('PageDown')
    await press('PageDown')
    expect(at()).toEqual([38, 0])
    expect(el.scrollTop).toBe(39 * 30 - 600 + 30)
  })

  test('scrollToRow counts rows, not group headers', async () => {
    const rows = makeRows(4).map((r, i) => ({ ...r, group: i < 2 ? 'g1' : 'g2' }))
    const g = mount({ rows })
    g.exposed!.scrollToRow(2)
    await nextTick()
    await nextTick()
    expect(at()).toEqual([4, 0])
  })

  test('the row being edited stays mounted, pinned at its offset, while it scrolls out', async () => {
    const g = mount({ rows: makeRows(300), editable: true })
    const el = layout(g)
    await focusCell(g, 1, 0)
    await press('Enter')
    const input = $(g, '.dg__editor') as HTMLInputElement
    input.value = 'kept'
    input.dispatchEvent(new Event('input'))
    await scrollTo(el, 3030)
    await nextTick()
    // The same element: the editor never unmounted, and its draft is intact.
    expect($(g, '.dg__editor')).toBe(input)
    expect(input.value).toBe('kept')
    const row = input.closest<HTMLElement>('.dg__body-row')!
    expect(row.classList.contains('dg__row--pinned')).toBe(true)
    expect(row.style.top).toBe(`${30 + 1 * 30}px`)
    expect(g.edits).toEqual([])
    keydown(input, 'Enter')
    await nextTick()
    await nextTick()
    expect(g.edits).toEqual([{ rowKey: 'r1', columnId: 'name', value: 'kept', text: 'kept' }])
    // Committed, the row is no longer pinned out of the window.
    expect($(g, '.dg__row--pinned')).toBeNull()
  })

  test('wrap applies only while the grid is not windowed', () => {
    const small = mount({ rows: makeRows(5), overflow: 'wrap' })
    expect($(small, '.dg--wrap')).not.toBeNull()
    small.unmount()
    mounted = null
    const big = mount({ rows: makeRows(300), overflow: 'wrap' })
    expect($(big, '.dg--wrap')).toBeNull()
  })
})

describe('states', () => {
  test('pending shows the loading state and no grid or footer', () => {
    const g = mount({ status: 'pending' })
    expect($(g, '.dg__state')!.textContent).toContain('Loading')
    expect($(g, '[role="grid"]')).toBeNull()
    expect($(g, '.dg__footer')).toBeNull()
  })

  test('error shows the message and Retry emits retry', async () => {
    const g = mount({ status: 'error', error: new Error('disk on fire') })
    expect($(g, '.dg__state')!.textContent).toContain('disk on fire')
    $(g, '.dg__state button')!.click()
    expect(g.retries).toBe(1)
    expect($(g, '[role="grid"]')).toBeNull()
  })

  test('no rows shows the empty state, with its own title', () => {
    const g = mount({ rows: [], emptyTitle: 'Nothing here', emptyDescription: 'Add a row' })
    expect($(g, '.dg__empty')!.textContent).toContain('Nothing here')
    expect($(g, '.dg__empty')!.textContent).toContain('Add a row')
    expect($$(g, '.dg__body-row')).toEqual([])
    expect($(g, '.dg__footer')!.textContent).toContain('0 rows')
  })

  test('group headers show their label and count; an empty group reads —', () => {
    const rows = makeRows(4).map((r, i) => ({ ...r, group: i === 0 ? '' : i < 3 ? 'b' : 'c' }))
    const g = mount({ rows })
    expect($$(g, '.dg__group-cell').map((e) => e.textContent!.replace(/\s+/g, ' ').trim())).toEqual(
      ['— 1', 'b 2', 'c 1'],
    )
  })

  test('rows without a group sit under their own header, not the group before them', () => {
    const rows = makeRows(4).map((r, i) => (i === 0 ? { ...r, group: 'A' } : r))
    const g = mount({ rows })
    const kinds = $$(g, '.dg__group, .dg__body-row').map((e) =>
      e.matches('.dg__group') ? e.textContent!.replace(/\s+/g, ' ').trim() : 'row',
    )
    expect(kinds).toEqual(['A 1', 'row', '— 3', 'row', 'row', 'row'])
  })

  test('the footer says 1 row and 1 column', () => {
    const g = mount({
      columns: [COLUMNS[0]!],
      rows: [{ key: 'a', cells: { name: 'a' }, issue: 'ragged' }],
    })
    const text = $(g, '.dg__footer')!.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('1 row · 1 column')
    expect(text).toContain('1 row flagged')
  })

  test('the footer counts rows, columns, sort and flagged rows', () => {
    const rows: DsGridRow[] = [
      { key: 'a', cells: { name: 'a' }, issue: 'ragged' },
      { key: 'b', cells: { name: 'b' }, cellIssues: { name: 'bad' } },
      { key: 'c', cells: { name: 'c' }, cellIssues: {} },
      { key: 'd', cells: { name: 'd' } },
    ]
    const g = mount({ rows, sort: { column: 'name', dir: 'desc' } })
    const text = $(g, '.dg__footer')!.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('4 rows · 5 columns')
    expect(text).toContain('sorted by Name ↓')
    expect(text).toContain('2 rows flagged')
    expect(text).not.toContain('windowed')
  })

  test('footer false hides the footer', () => {
    const g = mount({ footer: false })
    expect($(g, '.dg__footer')).toBeNull()
  })

  test('cell issues mark the cell invalid with the issue as its title', () => {
    const rows: DsGridRow[] = [{ key: 'b', cells: { name: 'b' }, cellIssues: { name: 'bad' } }]
    const g = mount({ rows })
    expect(cell(g, 0, 0).getAttribute('aria-invalid')).toBe('true')
    expect(cell(g, 0, 0).getAttribute('title')).toBe('bad')
    expect(cell(g, 0, 1).getAttribute('aria-invalid')).toBeNull()
  })

  test('the cell slot passes the column grouping: a number column groups as one', () => {
    const seen: Record<string, boolean | undefined> = {}
    const rows: DsGridRow[] = [
      { key: 'a', cells: { name: 'a', n: 12_345 } },
      { key: 'b', cells: { name: 'b', n: 9_999 } },
    ]
    mounted = mountComponent(
      DsDataGrid,
      { columns: COLUMNS.slice(0, 2), rows, sort: null, widths: {} },
      {
        cell: ((p: { column: DsGridColumn; grouping?: boolean }) => {
          seen[p.column.id] = p.grouping
          return null
        }) as () => unknown,
      },
    )
    expect(seen).toEqual({ name: undefined, n: true })
  })

  test('a link click emits openLink with the row key', () => {
    const g = mount()
    cell(g, 1, 4).querySelector('button')!.click()
    expect(g.links).toEqual([[{ label: 'L1', target: 'T1' }, 'r1']])
  })
})

describe('editing, continued', () => {
  async function startEdit(g: Grid, r: number, c: number, key = 'Enter') {
    await focusCell(g, r, c)
    await press(key)
    return $(g, '.dg__editor') as HTMLInputElement | HTMLTextAreaElement
  }
  async function type(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  const lines = (text: string) => [{ key: 'r0', cells: { name: text, n: 1 } }]

  describe('a cell with a line break edits in a textarea', () => {
    test('the editor is a textarea, and the committed text keeps the break', async () => {
      const g = mount({ editable: true, rows: lines('line one\nline two') })
      const editor = await startEdit(g, 0, 0)
      expect(editor.tagName).toBe('TEXTAREA')
      expect(editor.value).toBe('line one\nline two')
      expect(editor.getAttribute('rows')).toBe('2')
      await type(editor, 'line one\nline 2')
      keydown(editor, 'Enter')
      await nextTick()
      expect(g.edits).toEqual([
        { rowKey: 'r0', columnId: 'name', value: 'line one\nline 2', text: 'line one\nline 2' },
      ])
    })

    test('a single-line cell still edits in an input', async () => {
      const g = mount({ editable: true, rows: lines('one line') })
      expect((await startEdit(g, 0, 0)).tagName).toBe('INPUT')
    })

    test('Shift+Enter is the textarea own newline: no commit', async () => {
      const g = mount({ editable: true, rows: lines('a\nb') })
      const editor = await startEdit(g, 0, 0)
      expect(keydown(editor, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false)
      await nextTick()
      expect(g.edits).toEqual([])
      expect($(g, '.dg__editor')).toBe(editor)
    })

    test('Alt+Enter adds a line at the caret', async () => {
      const g = mount({ editable: true, rows: lines('a\nb') })
      const editor = (await startEdit(g, 0, 0)) as HTMLTextAreaElement
      editor.setSelectionRange(1, 1)
      expect(keydown(editor, 'Enter', { altKey: true }).defaultPrevented).toBe(true)
      await nextTick()
      expect(editor.value).toBe('a\n\nb')
      expect(g.edits).toEqual([])
      expect(editor.getAttribute('rows')).toBe('3')
    })

    test('a CRLF cell commits with CRLF breaks, whatever the textarea holds', async () => {
      const g = mount({ editable: true, rows: lines('x\r\ny') })
      const editor = await startEdit(g, 0, 0)
      await type(editor, 'x\ny\nz')
      keydown(editor, 'Enter')
      await nextTick()
      expect(g.edits.map((e) => e.text)).toEqual(['x\r\ny\r\nz'])
    })

    test('an unchanged CRLF cell commits nothing', async () => {
      const g = mount({ editable: true, rows: lines('x\r\ny') })
      const editor = await startEdit(g, 0, 0)
      await type(editor, 'x\ny')
      keydown(editor, 'Enter')
      await nextTick()
      expect(g.edits).toEqual([])
    })
  })

  test('an untouched cell that mixes line breaks commits nothing', async () => {
    const g = mount({ editable: true, rows: lines('x\r\ny\nz') })
    keydown(await startEdit(g, 0, 0), 'Enter')
    await nextTick()
    expect(g.edits).toEqual([])
  })

  test('a day that does not exist edits as text', async () => {
    const columns: DsGridColumn[] = [{ id: 'd', label: 'D', type: 'date' }]
    const rows = ['2026-02-30', '2026-13-01', '2024-02-29', ''].map((d, i) => ({
      key: `r${i}`,
      cells: { d },
    }))
    const g = mount({ editable: true, columns, rows })
    const types: string[] = []
    for (let r = 0; r < rows.length; r++) {
      const editor = (await startEdit(g, r, 0)) as HTMLInputElement
      types.push(editor.type)
      keydown(editor, 'Escape')
      await nextTick()
      await nextTick()
    }
    expect(types).toEqual(['text', 'text', 'date', 'date'])
  })

  describe('keys that belong to an input method', () => {
    const ime = { isComposing: true, keyCode: 229 }

    test('Enter and Escape during composition leave a cell editor open', async () => {
      for (const text of ['one line', 'two\nlines']) {
        const g = mount({ editable: true, rows: lines(text) })
        const editor = await startEdit(g, 0, 0)
        let reached = 0
        g.host.addEventListener('keydown', () => reached++)
        keydown(editor, 'Enter', ime)
        keydown(editor, 'Escape', ime)
        await nextTick()
        expect($(g, '.dg__editor') === editor).toBe(true)
        expect(reached).toBe(0)
        g.unmount()
        mounted = null
      }
    })

    test('Enter and Escape during composition leave the header editor open', async () => {
      const g = mount({ editableHeader: true })
      keydown(header(g, 'Name').querySelector('.dg__sort')!, 'F2')
      await nextTick()
      const editor = $(g, '.dg__header-editor')!
      keydown(editor, 'Enter', ime)
      keydown(editor, 'Escape', ime)
      await nextTick()
      expect($(g, '.dg__header-editor') === editor).toBe(true)
    })
  })

  describe('focus follows the edited cell', () => {
    test('to where a commit sorts its row', async () => {
      const g = mount({ editable: true, sort: { column: 'name', dir: 'asc' } })
      g.props.onEdit = (e: DsGridEdit) => {
        g.props.rows = g.props.rows.map((r) =>
          r.key === e.rowKey ? { ...r, cells: { ...r.cells, name: e.value } } : r,
        )
      }
      const editor = await startEdit(g, 0, 0)
      await type(editor, 'zzz')
      keydown(editor, 'Enter')
      await nextTick()
      await nextTick()
      expect(at()).toEqual([2, 0])
      expect(focused()!.textContent!.trim()).toBe('zzz')
    })

    test('past rows added above it while it was edited', async () => {
      const g = mount({ editable: true })
      const editor = await startEdit(g, 1, 0)
      g.props.rows = [{ key: 'new', cells: { name: 'new' } }, ...makeRows(3)]
      await nextTick()
      keydown(editor, 'Escape')
      await nextTick()
      await nextTick()
      expect(at()).toEqual([2, 0])
      expect(focused()!.textContent!.trim()).toBe('row 1')
    })
  })

  describe('an edit whose target changes under it is cancelled', () => {
    test('another record under the same key closes the editor, even with the same text in the cell', async () => {
      const g = mount({ editable: true, rows: makeRows(3) })
      const same = (n: number, name: string) => ({ key: `r${n}`, cells: { name, tags: ['todo'] } })
      g.props.rows = [same(0, 'ann'), same(1, 'bob'), same(2, 'cat')]
      await nextTick()
      const editor = await startEdit(g, 1, 3)
      await type(editor, 'done')
      // `ann` is gone, so `cat` now has bob's key.
      g.props.rows = [same(0, 'bob'), same(1, 'cat')]
      await nextTick()
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
      expect(g.edits).toEqual([])
    })

    test('the host applying an earlier edit of the row late keeps the next edit open', async () => {
      const g = mount({ editable: true })
      const first = await startEdit(g, 1, 0)
      await type(first, ' renamed ')
      keydown(first, 'Enter')
      await nextTick()
      const second = await startEdit(g, 1, 1)
      await type(second, '7')
      // The host stores the trimmed value of the first edit.
      g.props.rows = makeRows(3).map((r) =>
        r.key === 'r1' ? { ...r, cells: { ...r.cells, name: 'renamed' } } : r,
      )
      await nextTick()
      expect($(g, '.dg__editor') === second).toBe(true)
      keydown(second, 'Enter')
      await nextTick()
      expect(g.edits.map((e) => [e.rowKey, e.columnId, e.value])).toEqual([
        ['r1', 'name', 'renamed'],
        ['r1', 'n', 7],
      ])
    })

    test('the host applying edits of two rows late keeps the next edit open', async () => {
      const g = mount({ editable: true })
      for (const row of [1, 2]) {
        const editor = await startEdit(g, row, 0)
        await type(editor, `new ${row}`)
        keydown(editor, 'Enter')
        await nextTick()
      }
      const open = await startEdit(g, 1, 1)
      await type(open, '7')
      g.props.rows = makeRows(3).map((r, i) =>
        i ? { ...r, cells: { ...r.cells, name: `new ${i}` } } : r,
      )
      await nextTick()
      expect($(g, '.dg__editor') === open).toBe(true)
    })

    test('a read-only column that changes with or after an edit of the grid keeps the next edit open', async () => {
      const columns = COLUMNS.map((c) => (c.id === 'n' ? { ...c, editable: false } : c))
      const saved = (cells: Record<string, unknown>) =>
        makeRows(3).map((r) =>
          r.key === 'r1' ? { ...r, cells: { ...r.cells, name: 'new', ...cells } } : r,
        )
      for (const appliedFirst of [false, true]) {
        const g = mount({ editable: true, columns })
        const first = await startEdit(g, 1, 0)
        await type(first, 'new')
        keydown(first, 'Enter')
        await nextTick()
        if (appliedFirst) g.props.rows = saved({})
        await nextTick()
        const next = await startEdit(g, 1, 3)
        await type(next, 'draft')
        g.props.rows = saved({ n: 99 })
        await nextTick()
        expect($(g, '.dg__editor') === next).toBe(true)
      }
    })

    test('a read-only id that changes closes the editor: the key names another record', async () => {
      const columns = COLUMNS.map((c) => (c.id === 'n' ? { ...c, editable: false } : c))
      const g = mount({ editable: true, columns })
      const editor = await startEdit(g, 1, 0)
      await type(editor, 'draft')
      g.props.rows = makeRows(3).map((r) => ({ ...r, cells: { ...r.cells, n: 99 } }))
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
      expect(g.edits).toEqual([])
    })

    test('a reload that changes the cell closes the editor; nothing is written', async () => {
      const g = mount({ editable: true })
      const editor = await startEdit(g, 1, 0)
      await type(editor, 'draft')
      // The file changed on disk: the same key now holds another record.
      g.props.rows = makeRows(3).map((r) =>
        r.key === 'r1' ? { ...r, cells: { ...r.cells, name: 'someone else' } } : r,
      )
      await nextTick()
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
      expect(g.edits).toEqual([])
      // Focus went back to the grid, not to the page.
      expect(at()).toEqual([1, 0])
    })

    test('new rows with the same text keep the edit open', async () => {
      const g = mount({ editable: true })
      const editor = await startEdit(g, 1, 0)
      await type(editor, 'draft')
      g.props.rows = makeRows(3)
      await nextTick()
      expect($(g, '.dg__editor')).toBe(editor)
    })

    test('a row that is gone closes the editor', async () => {
      const g = mount({ editable: true })
      await startEdit(g, 2, 0)
      g.props.rows = makeRows(2)
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
      expect(g.edits).toEqual([])
    })

    test('editText that changes for the edited cell closes the editor', async () => {
      const g = mount({ editable: true, editText: () => 'raw one' })
      await startEdit(g, 0, 0)
      g.props.editText = () => 'raw two'
      await nextTick()
      expect($(g, '.dg__editor')).toBeNull()
    })

    test('a header renamed under its open editor closes it', async () => {
      const g = mount({ editableHeader: true })
      const button = header(g, 'Name').querySelector<HTMLElement>('.dg__sort')!
      button.focus()
      keydown(button, 'F2')
      await nextTick()
      expect($(g, '.dg__header-editor')).not.toBeNull()
      g.props.columns = COLUMNS.map((c) => (c.id === 'name' ? { ...c, label: 'Who' } : c))
      await nextTick()
      await nextTick()
      expect($(g, '.dg__header-editor')).toBeNull()
      expect(g.headerEdits).toEqual([])
      expect(document.activeElement?.getAttribute('data-col')).toBe('name')
    })
  })

  test('a double click in the open editor keeps what was typed', async () => {
    const g = mount({ editable: true })
    const editor = await startEdit(g, 1, 0)
    await type(editor, 'draft')
    editor.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await nextTick()
    expect($(g, '.dg__editor')).toHaveProperty('value', 'draft')
  })

  test('blur commits without taking focus back', async () => {
    const g = mount({ editable: true })
    const outside = document.createElement('button')
    document.body.append(outside)
    try {
      const editor = await startEdit(g, 0, 1)
      await type(editor, '7')
      outside.focus()
      editor.dispatchEvent(new Event('blur'))
      await nextTick()
      await nextTick()
      expect(g.edits).toEqual([{ rowKey: 'r0', columnId: 'n', value: 7, text: '7' }])
      expect(document.activeElement).toBe(outside)
      expect(document.activeElement?.closest('.dg')).toBeNull()
    } finally {
      outside.remove()
    }
  })

  test('Escape returns focus to the cell', async () => {
    const g = mount({ editable: true })
    const editor = await startEdit(g, 2, 1)
    keydown(editor, 'Escape')
    await nextTick()
    await nextTick()
    expect(at()).toEqual([2, 1])
  })

  test('Escape in the header editor returns focus to the header', async () => {
    const g = mount({ editableHeader: true })
    const button = header(g, 'N').querySelector<HTMLElement>('.dg__sort')!
    button.focus()
    keydown(button, 'F2')
    await nextTick()
    keydown($(g, '.dg__header-editor')!, 'Escape')
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(header(g, 'N').querySelector('.dg__sort'))
  })

  test('a checkbox word the grid does not know follows the column words', async () => {
    const words: Record<string, string> = { r0: 'maybe', r1: 'Yes', r2: 'No' }
    const g = mount({ editable: true, editText: (row: DsGridRow) => words[row.key] })
    await focusCell(g, 0, 2)
    await press(' ')
    // r0 is checked (even rows are), so the toggle unchecks it: the column's "No".
    expect(g.edits).toEqual([{ rowKey: 'r0', columnId: 'done', value: false, text: 'No' }])
  })

  describe('description', () => {
    test('an editable grid describes its keys; a read-only one does not', () => {
      const g = mount({ editable: true, editableHeader: true })
      const grid = $(g, '[role="grid"]')!
      const id = grid.getAttribute('aria-describedby')!
      expect(g.host.querySelector(`[id="${id}"]`)?.textContent).toBe(
        'Enter or F2 to edit a cell, Escape to cancel. F2 on a column header to rename it.',
      )
      g.unmount()
      mounted = null
      const ro = mount()
      expect($(ro, '[role="grid"]')!.hasAttribute('aria-describedby')).toBe(false)
      expect($(ro, '.dg__hint')).toBeNull()
    })

    test('editable cells name their keys; link and read-only cells do not', () => {
      const g = mount({ editable: true })
      expect(cell(g, 0, 0).getAttribute('aria-keyshortcuts')).toBe('Enter F2')
      expect(cell(g, 0, 2).getAttribute('aria-keyshortcuts')).toBe('Space Enter F2')
      expect(cell(g, 0, 4).hasAttribute('aria-keyshortcuts')).toBe(false)
    })

    test('aria-colcount counts the row-number gutter', () => {
      const g = mount({ rowNumbers: true })
      expect($(g, '[role="grid"]')!.getAttribute('aria-colcount')).toBe(String(COLUMNS.length + 1))
    })
  })
})

describe('group headings and summaries', () => {
  const text = (e: Element) => e.textContent!.replace(/\s+/g, ' ').trim()
  const grouped = (n = 4) => makeRows(n).map((r, i) => ({ ...r, group: i < n / 2 ? 'g1' : 'g2' }))
  /** Each header row as its cells' text, empty cells included. */
  const headers = (g: Grid) => $$(g, '.dg__group').map((row) => [...row.children].map(text))
  const totals = (g: Grid) => [...$(g, '.dg__totals')!.children].map(text)
  const sum = (value: DsGridValue) => ({ name: 'Sum', value })

  test('a group shows its own summaries, each in its column, beside the name and count', () => {
    const g = mount({
      rows: grouped(),
      groups: {
        g1: { summaries: { n: sum(1), tags: { name: 'Unique', value: 2 } } },
        g2: { summaries: { n: sum(5) } },
      },
    })
    expect(headers(g)).toEqual([
      ['g1 2', 'Sum 1', '', 'Unique 2', ''],
      ['g2 2', 'Sum 5', '', '', ''],
    ])
    expect($(g, '.dgs')!.title).toBe('Sum 1')
  })

  test('the name covers the columns before the first summary, and the row number', () => {
    const groups = { g1: { summaries: { done: { name: 'Checked', value: 1 } } } }
    const g = mount({ rows: grouped(), groups, rowNumbers: true })
    expect($(g, '.dg__group--summaries .dg__group-lead')!.style.gridColumn).toContain('span 3')
    expect($(g, '.dg__group--summaries .dg__group-cell')!.getAttribute('aria-colspan')).toBe('3')
    expect(headers(g)[0]).toEqual(['g1 2', 'Checked 1', '', ''])
  })

  test("the first column's summary is a cell of its own, not part of the group's name", () => {
    const groups = { g1: { summaries: { name: { name: 'Filled', value: 2 } } } }
    for (const rowNumbers of [false, true]) {
      const g = mount({ rows: grouped(2), groups, rowNumbers })
      const row = $(g, '.dg__group--summaries')!
      expect(text(row.querySelector('[role="rowheader"]')!)).toBe('g1 1')
      expect(row.querySelector('[role="rowheader"]')!.getAttribute('aria-colspan')).toBe('1')
      expect($(g, '.dg__group-lead')!.style.gridColumn).toContain(`span ${rowNumbers ? 2 : 1}`)
      const first = row.querySelector('[role="gridcell"]')!
      expect(text(first)).toBe('Filled 2')
      expect(first.getAttribute('aria-colindex')).toBe(rowNumbers ? '2' : '1')
      g.unmount()
    }
  })

  test('summaries and labels added to a reactive record later are drawn', async () => {
    const summaries = reactive<Record<string, DsGridSummary>>({})
    const groups = reactive<Record<string, DsGridGroup>>({})
    const g = mount({ rows: grouped(), summaries, groups })
    expect($(g, '.dg__totals')).toBeNull()
    summaries.n = sum(6)
    groups.g1 = { label: 'One', summaries: { n: sum(1) } }
    await nextTick()
    expect(totals(g)[1]).toBe('Sum 6')
    expect(headers(g)).toEqual([['One 2', 'Sum 1', '', '', ''], ['g2 2']])
    summaries.n = sum(7)
    await nextTick()
    expect(totals(g)[1]).toBe('Sum 7')
  })

  test("the rows without a group take their label and summaries from ''", () => {
    const rows = makeRows(3).map((r, i) => (i === 0 ? { ...r, group: 'A' } : r))
    const g = mount({ rows, groups: { '': { label: 'None', summaries: { n: sum(3) } } } })
    expect(headers(g)).toEqual([['A 1'], ['None 2', 'Sum 3', '', '', '']])
  })

  test('columns start wide enough for their summaries and the group name', () => {
    const start = (extra: Record<string, unknown>) => {
      const g = mount({ rows: grouped(), ...extra })
      const widths = $(g, '.dg')!.style.getPropertyValue('--ds-grid-cols').split(' ')
      g.unmount()
      return widths.map((w) => parseInt(w))
    }
    const label = 'a long group name'
    const average = { name: 'Average', value: 1.25 }
    const plain = start({ groups: { g1: { label } } })
    expect(plain).toEqual(start({}))
    // `Average 1.25`: 12 characters at 8 px, and 24 px of padding.
    expect(start({ summaries: { n: average } })[1]).toBe(120)
    const [name, n] = start({ groups: { g1: { label, summaries: { n: average } } } })
    // The name, a count of one digit and their two gaps: 21 characters.
    expect([name, n]).toEqual([192, 120])
    // With columns to spread over, the name widens none of them.
    const far = { g1: { label, summaries: { tags: { name: 'Unique', value: 2 } } } }
    expect(start({ groups: far })[0]).toBe(plain[0])
  })

  test('summaries follow their group and column through a sort and a column change', async () => {
    const g = mount({
      rows: grouped(),
      groups: { g1: { summaries: { n: sum(1) } }, g2: { summaries: { n: sum(5) } } },
      sort: { column: 'n', dir: 'desc' },
    })
    expect(headers(g).map((h) => h.slice(0, 2))).toEqual([
      ['g1 2', 'Sum 1'],
      ['g2 2', 'Sum 5'],
    ])
    g.props.columns = [COLUMNS[0]!, COLUMNS[4]!, COLUMNS[1]!]
    await nextTick()
    expect(headers(g)).toEqual([
      ['g1 2', 'Sum 1'],
      ['g2 2', 'Sum 5'],
    ])
    expect($(g, '.dg__group-lead')!.style.gridColumn).toContain('span 2')
  })

  test('a value reads as a cell of its column does, and an empty one as —', () => {
    const rows = [{ key: 'a', cells: { name: 'a', n: 12_345 } }]
    const g = mount({
      columns: COLUMNS.slice(0, 3),
      rows,
      summaries: { name: { name: 'Count', value: 1 }, n: sum(2_000), done: sum(null) },
    })
    expect(totals(g)).toEqual(['Count 1', 'Sum 2,000', 'Sum —'])
    g.unmount()
    // A text column groups no digits below 10,000, whatever its id.
    const odd = mount({
      columns: [{ id: 'constructor', label: 'C', type: 'text' }],
      summaries: { constructor: { name: 'Count', value: 1234 } },
    })
    expect(totals(odd)).toEqual(['Count 1234'])
    odd.unmount()
    // No cell reaches 10,000 but the sum does.
    const small = mount({ summaries: { n: sum(12_000) } })
    expect(totals(small)[1]).toBe('Sum 12,000')
  })

  test('the bottom row counts as a row and stays when there are no rows', () => {
    const g = mount({ summaries: { n: sum(3) }, rowNumbers: true })
    expect(totals(g)).toEqual(['', '', 'Sum 3', '', '', ''])
    expect($(g, '[role="grid"]')!.getAttribute('aria-rowcount')).toBe('5')
    expect($(g, '.dg__totals')!.getAttribute('aria-rowindex')).toBe('5')
    g.unmount()
    expect(totals(mount({ rows: [], summaries: { n: sum(0) } }))[1]).toBe('Sum 0')
  })

  test('a summary of no column draws nothing; neither does an inherited name', () => {
    const g = mount({
      // A checkbox column has no fitted width of its own to find first.
      columns: [
        ...COLUMNS,
        { id: 'constructor', label: 'C', type: 'text' },
        { id: 'toString', label: 'S', type: 'checkbox' },
      ],
      rows: makeRows(2).map((r) => ({ ...r, group: 'constructor' })),
      groups: { other: { summaries: { n: sum(1) } } },
      summaries: { gone: sum(1) },
    })
    expect($(g, '.dg__totals')).toBeNull()
    expect($(g, '.dg__group--summaries')).toBeNull()
    expect(headers(g)).toEqual([['constructor 2']])
    expect($(g, '.dg')!.style.getPropertyValue('--ds-grid-cols')).not.toContain('NaN')
    expect($(g, '[role="grid"]')!.getAttribute('aria-rowcount')).toBe('3')
  })

  test('groups that share a label stay apart', () => {
    const g = mount({
      rows: grouped(),
      groups: {
        g1: { label: 'Lamp', summaries: { n: sum(1) } },
        g2: { label: 'Lamp', summaries: { n: sum(5) } },
      },
    })
    expect(headers(g).map((h) => h.slice(0, 2))).toEqual([
      ['Lamp 2', 'Sum 1'],
      ['Lamp 2', 'Sum 5'],
    ])
  })

  test('the group slot replaces the name and keeps the count; its link owns its keys', () => {
    const seen: unknown[] = []
    mounted = mountComponent(
      DsDataGrid,
      {
        columns: COLUMNS,
        rows: grouped(),
        sort: null,
        widths: {},
        groups: { g1: { label: 'One' } },
      },
      {
        group: ((p: { group: string; label: string; count: number }) => {
          seen.push({ ...p })
          return h('a', { href: `#${p.group}` }, `Go ${p.label}`)
        }) as () => unknown,
      },
    )
    expect(seen).toEqual([
      { group: 'g1', label: 'One', count: 2 },
      { group: 'g2', label: 'g2', count: 2 },
    ])
    const cells = [...mounted.host.querySelectorAll('.dg__group-cell')]
    expect(cells.map(text)).toEqual(['Go One 2', 'Go g2 2'])
    const link = mounted.host.querySelector('a')!
    expect(link.tabIndex).toBe(0)
    expect(keydown(link, 'Enter').defaultPrevented).toBe(false)
  })
})
