/**
 * The first block covers arrow navigation with nothing active — the state after
 * a caller drives `activeKey` to a key the list does not hold, and the one where
 * a wrap-around computed off `findIndex`'s `-1` lands on the wrong row.
 */
import { describe, expect, test, vi } from 'vitest'

import { h, nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsCommandPalette from '../../app/components/DsCommandPalette.vue'

const GROUPS = [
  {
    label: 'Actions',
    items: [
      { key: 'one', label: 'One' },
      { key: 'two', label: 'Two' },
      { key: 'three', label: 'Three' },
      { key: 'four', label: 'Four' },
      { key: 'five', label: 'Five' },
    ],
  },
]

/** Mount the open palette and return its keydown target. */
function openPalette(active: string[], props: Record<string, unknown> = {}) {
  const mounted = mountComponent(DsCommandPalette, {
    modelValue: true,
    groups: GROUPS,
    ...props,
    'onUpdate:activeKey': (key: string | null) => active.push(key ?? ''),
  })
  return { mounted, input: mounted.host.querySelector('input')! }
}

function arrow(target: Element, key: 'ArrowUp' | 'ArrowDown') {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

describe('DsCommandPalette', () => {
  test('ArrowUp with nothing active lands on the LAST item', () => {
    const active: string[] = []
    const { mounted, input } = openPalette(active, { activeKey: 'gone' })

    arrow(input, 'ArrowUp')

    expect(active.at(-1)).toBe('five')
    mounted.unmount()
  })

  test('server-ranked rows that arrive after an arrow key leave its row active', async () => {
    const chosen: string[] = []
    const props = reactive({
      modelValue: true,
      filter: 'none' as const,
      groups: GROUPS,
      onSelect: (key: string) => chosen.push(key),
    })
    const mounted = mountComponent(DsCommandPalette, props)
    const input = mounted.host.querySelector('input')!
    arrow(input, 'ArrowDown')
    props.groups = [{ label: 'Records', items: [{ key: 'late', label: 'Late' }] }, ...GROUPS]
    await nextTick()
    expect(mounted.host.textContent).toContain('Late')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(chosen).toEqual(['two'])
    mounted.unmount()
  })

  test('ArrowDown with nothing active lands on the first item', () => {
    const active: string[] = []
    const { mounted, input } = openPalette(active, { activeKey: 'gone' })

    arrow(input, 'ArrowDown')

    expect(active.at(-1)).toBe('one')
    mounted.unmount()
  })

  test('arrows still wrap around from the ends once an item is active', () => {
    const active: string[] = []
    const { mounted, input } = openPalette(active)

    arrow(input, 'ArrowUp') // from one, wraps to five
    expect(active.at(-1)).toBe('five')
    arrow(input, 'ArrowDown') // wraps back to one
    expect(active.at(-1)).toBe('one')

    mounted.unmount()
  })
})

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
}

describe('DsCommandPalette disabled rows', () => {
  test('the arrows pass over them', () => {
    const active: string[] = []
    const rows = [
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B', disabled: true },
      { key: 'c', label: 'C' },
    ]
    const { mounted, input } = openPalette(active, { groups: [{ items: rows }] })
    arrow(input, 'ArrowDown')
    arrow(input, 'ArrowDown')
    expect(active).toEqual(['a', 'c', 'a'])
    mounted.unmount()
  })
})

describe('DsCommandPalette pointer', () => {
  test('a row becomes active when the pointer moves, not when it scrolls under it', async () => {
    const { mounted } = openPalette([])
    const row = mounted.host.querySelectorAll('.ds-command-palette__row')[2]!
    row.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    expect(text(mounted.host.querySelector('[data-active]'))).toBe('One')
    row.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
    await nextTick()
    expect(text(mounted.host.querySelector('[data-active]'))).toBe('Three')
    mounted.unmount()
  })

  test('pressing the mouse on a row leaves focus in the field', () => {
    const { mounted } = openPalette([])
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    mounted.host.querySelector('.ds-command-palette__row')!.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    mounted.unmount()
  })
})

describe('DsCommandPalette ⌫ on an empty field', () => {
  test('does not emit while the key is held, as when it cleared the query', () => {
    let fired = 0
    const { mounted, input } = openPalette([], { onBackspaceEmpty: () => fired++ })
    press(input, 'Backspace', { repeat: true })
    expect(fired).toBe(0)
    mounted.unmount()
  })

  test('emits backspace-empty when the field is empty', () => {
    let fired = 0
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      onBackspaceEmpty: () => fired++,
    })
    press(mounted.host.querySelector('input')!, 'Backspace')
    expect(fired).toBe(1)
    mounted.unmount()
  })

  test('does not emit when the field has text', () => {
    let fired = 0
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      query: 'on',
      onBackspaceEmpty: () => fired++,
    })
    press(mounted.host.querySelector('input')!, 'Backspace')
    expect(fired).toBe(0)
    mounted.unmount()
  })

  test('does not emit while an IME composes', () => {
    let fired = 0
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      onBackspaceEmpty: () => fired++,
    })
    press(mounted.host.querySelector('input')!, 'Backspace', { isComposing: true })
    expect(fired).toBe(0)
    mounted.unmount()
  })
})

describe('DsCommandPalette slots and hints', () => {
  const HINTED = [
    {
      label: 'In here',
      items: [
        { key: 'a', label: 'Fix safe issues', trailingText: 'At once, with Undo' },
        { key: 'b', label: 'New task', trailingHint: '⌘N' },
      ],
    },
  ]

  test('with no slots, nothing new renders', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.querySelector('.ds-command-palette__lead')).toBeNull()
    expect(mounted.host.querySelector('.ds-command-palette__foot')).toBeNull()
    expect(mounted.host.querySelector('.ds-command-palette__field')!.className).not.toContain(
      'flex',
    )
    mounted.unmount()
  })

  test('the field lead renders before the input', () => {
    const mounted = mountComponent(
      DsCommandPalette,
      { modelValue: true, groups: GROUPS },
      { 'field-lead': () => h('span', { class: 'token' }, 'in Projects') },
    )
    const field = mounted.host.querySelector('.ds-command-palette__field')!
    expect(field.firstElementChild!.className).toBe('token')
    expect(field.lastElementChild!.tagName).toBe('INPUT')
    mounted.unmount()
  })

  test('item-lead renders once per row with that row’s item', () => {
    const mounted = mountComponent(
      DsCommandPalette,
      { modelValue: true, groups: GROUPS },
      // `mountComponent` types slots as `() => unknown`; a scoped slot gets its props.
      { 'item-lead': (slot?: unknown) => h('b', (slot as { item: { key: string } }).item.key) },
    )
    const leads = [...mounted.host.querySelectorAll('.ds-command-palette__lead')]
    expect(leads.map((el) => el.textContent)).toEqual(['one', 'two', 'three', 'four', 'five'])
    mounted.unmount()
  })

  test('the foot renders under the list', () => {
    const mounted = mountComponent(
      DsCommandPalette,
      { modelValue: true, groups: GROUPS },
      { foot: () => '↑↓ to move' },
    )
    expect(mounted.host.querySelector('.ds-command-palette__foot')!.textContent).toBe('↑↓ to move')
    mounted.unmount()
  })

  test('a text hint renders as text and a chord hint as a kbd', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: HINTED })
    const hints = [...mounted.host.querySelectorAll('.ds-command-palette__hint')]
    expect(hints.map((el) => [el.tagName, el.textContent!.trim()])).toEqual([
      ['SPAN', 'At once, with Undo'],
      ['KBD', '⌘N'],
    ])
    mounted.unmount()
  })

  test('the filter matches the text hint', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: HINTED,
      query: 'undo',
    })
    const rows = [...mounted.host.querySelectorAll('.ds-command-palette__row')]
    expect(rows.map((el) => el.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      'Fix safe issues At once, with Undo',
    ])
    mounted.unmount()
  })

  test('the active row carries data-active', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      activeKey: 'two',
    })
    const active = [...mounted.host.querySelectorAll('.ds-command-palette__row[data-active]')]
    expect(active.map((el) => el.textContent!.trim())).toEqual(['Two'])
    mounted.unmount()
  })
})

describe('DsCommandPalette mounted already open', () => {
  test('the first row is active, so Enter takes it', async () => {
    const picked: string[] = []
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      onSelect: (key: string) => picked.push(key),
    })
    expect(text(mounted.host.querySelector('[data-active]'))).toBe('One')
    press(mounted.host.querySelector('input')!, 'Enter')
    expect(picked).toEqual(['one'])
    mounted.unmount()
  })

  test('the first row that matches the starting query is active', () => {
    const active: string[] = []
    const { mounted } = openPalette(active, { query: 'thr' })
    expect(active).toEqual(['three'])
    mounted.unmount()
  })

  test('a row the caller made active stays active', () => {
    const active: string[] = []
    const { mounted } = openPalette(active, { activeKey: 'two' })
    expect(active).toEqual([])
    mounted.unmount()
  })
})

describe('DsCommandPalette look', () => {
  test('`look` lands as data-palette-look on the modal content', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      look: 'plain',
    })
    const surface = mounted.host.querySelector('[data-palette-look]')
    expect(surface?.getAttribute('data-palette-look')).toBe('plain')
    expect(surface?.contains(mounted.host.querySelector('input'))).toBe(true)
    mounted.unmount()
  })

  test('with no `look`, the attribute is absent', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.querySelector('[data-palette-look]')).toBeNull()
    mounted.unmount()
  })
})

describe('DsCommandPalette semantics', () => {
  test('the input is a combobox over a listbox of options', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [...GROUPS, { items: [{ key: 'six', label: 'Six', disabled: true }] }],
      activeKey: 'two',
    })
    const input = mounted.host.querySelector('input')!
    const list = mounted.host.querySelector('[role="listbox"]')!
    expect(list.classList.contains('ds-command-palette__list')).toBe(true)
    expect(input.getAttribute('role')).toBe('combobox')
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-controls')).toBe(list.id)

    const options = [...list.querySelectorAll('[role="option"]')]
    expect(options).toHaveLength(6)
    expect(new Set(options.map((el) => el.id)).size).toBe(6)
    expect(options.map((el) => el.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
    ])
    expect(options[5]!.getAttribute('aria-disabled')).toBe('true')

    const active = mounted.host.querySelector('[data-active]')!
    expect(input.getAttribute('aria-activedescendant')).toBe(active.id)
    mounted.unmount()
  })

  test('the dialog is named', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.firstElementChild!.getAttribute('aria-label')).toBe('Command palette')
    mounted.unmount()
  })

  test('no option is a tab stop: focus stays in the field', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    const options = [...mounted.host.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.map((el) => el.tabIndex)).toEqual([-1, -1, -1, -1, -1])
    mounted.unmount()
  })

  test('keys that differ only in whitespace get their own ids, valid ones', () => {
    const keys = ['a b', 'a-b', 'a  b', 'a%20b', 'a\tb', 'group-0']
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [{ label: 'Mixed', items: keys.map((key) => ({ key, label: key })) }],
      activeKey: 'a b',
    })
    const ids = [
      ...mounted.host.querySelectorAll('[role="option"], .ds-command-palette__section'),
    ].map((el) => el.id)
    expect(new Set(ids).size).toBe(keys.length + 1)
    expect(ids.filter((id) => id === '' || /\s/.test(id))).toEqual([])
    const active = mounted.host.querySelector('[data-active]')!
    expect(mounted.host.querySelector('input')!.getAttribute('aria-activedescendant')).toBe(
      active.id,
    )
    mounted.unmount()
  })

  test('an active key the list does not hold is neither pointed at nor chosen', () => {
    const picked: string[] = []
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      activeKey: 'gone',
      onSelect: (key: string) => picked.push(key),
    })
    const input = mounted.host.querySelector('input')!
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    press(input, 'Enter')
    expect(picked).toEqual([])
    mounted.unmount()
  })

  test('Escape during composition reaches neither the palette nor the dialog around it', () => {
    const closes: boolean[] = []
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      'onUpdate:modelValue': (value: boolean) => closes.push(value),
    })
    let reached = 0
    mounted.host.addEventListener('keydown', () => reached++)
    const input = mounted.host.querySelector('input')!
    press(input, 'Escape', { isComposing: true })
    expect([reached, closes]).toEqual([0, []])
    press(input, 'Escape')
    expect([reached, closes]).toEqual([1, [false]])
    mounted.unmount()
  })

  test('two groups with the same label keep their rows apart while filtering', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [
        { label: 'Actions', items: [{ key: 'a', label: 'Alpha' }] },
        { label: 'Pages', items: [{ key: 'z', label: 'Zed' }] },
        { label: 'Actions', items: [{ key: 'c', label: 'Alps' }] },
      ],
    })
    const input = mounted.host.querySelector('input')!
    for (const query of ['al', 'zed', '']) {
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
    }
    expect(rowLabels(mounted.host)).toEqual(['Alpha', 'Zed', 'Alps'])
    expect(warn.mock.calls.filter(([m]) => String(m).includes('Duplicate keys'))).toEqual([])
    warn.mockRestore()
    mounted.unmount()
  })

  test('a labelled group names its options; an unlabelled one adds no group', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [...GROUPS, { items: [{ key: 'six', label: 'Six' }] }],
    })
    const groups = [...mounted.host.querySelectorAll('[role="group"]')]
    expect(groups).toHaveLength(1)
    const heading = mounted.host.querySelector(`#${groups[0]!.getAttribute('aria-labelledby')}`)
    expect(heading?.textContent?.trim()).toBe('Actions')
    mounted.unmount()
  })

  test('arrowing moves aria-activedescendant with the active row', async () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    const input = mounted.host.querySelector('input')!
    arrow(input, 'ArrowDown')
    await Promise.resolve()
    const active = mounted.host.querySelector('[data-active]')!
    expect(active.textContent!.trim()).toBe('Two')
    expect(input.getAttribute('aria-activedescendant')).toBe(active.id)
    mounted.unmount()
  })

  test('with no matches the combobox is collapsed and points at nothing', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      query: 'zzz',
    })
    const input = mounted.host.querySelector('input')!
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    mounted.unmount()
  })
})

/** Poll until `check` holds, or throw naming what never arrived. */
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 50; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

describe('DsCommandPalette reopening', () => {
  test('with a parent-controlled query, reopening makes the first item active', async () => {
    const state = reactive<Record<string, unknown>>({
      modelValue: true,
      groups: GROUPS,
      query: '',
      activeKey: null,
    })
    Object.assign(state, {
      'onUpdate:modelValue': (value: boolean) => (state.modelValue = value),
      'onUpdate:query': (value: string) => (state.query = value),
      'onUpdate:activeKey': (value: string | null) => (state.activeKey = value),
    })
    const mounted = mountComponent(DsCommandPalette, state)

    // The parent sets a search that narrows the list to 'three', then closes the palette.
    state.query = 'three'
    await waitFor(() => state.activeKey === 'three', "the filtered list's first hit")
    state.modelValue = false
    await nextTick()

    state.modelValue = true
    await waitFor(() => state.query === '', 'the query to clear on reopen')
    await nextTick()

    expect(state.activeKey).toBe('one')
    expect(mounted.host.querySelector('[data-active]')!.textContent!.trim()).toBe('One')

    mounted.unmount()
  })
})

describe('DsCommandPalette scrolling', () => {
  test('an arrow move scrolls the new active row into view', () => {
    const scrolled: string[] = []
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.textContent?.trim() ?? '')
    })
    const active: string[] = []
    const { mounted, input } = openPalette(active)

    arrow(input, 'ArrowUp')

    expect(scrolled).toEqual(['Five'])
    spy.mockRestore()
    mounted.unmount()
  })
})

const wait = () => new Promise((resolve) => setTimeout(resolve, 0))
const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim()
const rowLabels = (host: HTMLElement) =>
  [...host.querySelectorAll('.ds-command-palette__row')].map((el) => text(el))

describe('DsCommandPalette filter="none"', () => {
  test('shows server-ranked rows the query does not match', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      query: 'zzz',
      filter: 'none',
    })
    expect(rowLabels(mounted.host)).toEqual(['One', 'Two', 'Three', 'Four', 'Five'])
    mounted.unmount()
  })

  test('the default still filters locally', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      query: 'zzz',
    })
    expect(rowLabels(mounted.host)).toEqual([])
    mounted.unmount()
  })
})

describe('DsCommandPalette loading and error', () => {
  test('loading marks the list busy and says so when there are no rows', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [],
      loading: true,
    })
    expect(mounted.host.querySelector('[role=listbox]')!.getAttribute('aria-busy')).toBe('true')
    expect(text(mounted.host.querySelector('.ds-command-palette__empty'))).toBe('Searching…')
    expect(text(mounted.host.querySelector('[role=status]'))).toBe('')
    mounted.unmount()
  })

  test('with no rows and not loading, the list is no listbox, so it owns no options', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: [] })
    expect(mounted.host.querySelector('[role=listbox]')).toBeNull()
    expect(text(mounted.host.querySelector('.ds-command-palette__empty'))).toBe('No matches')
    mounted.unmount()
  })

  test('not loading, the list is not busy', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.querySelector('[role=listbox]')!.hasAttribute('aria-busy')).toBe(false)
    mounted.unmount()
  })

  test('an error shows its message instead of "No matches" and is announced', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: [],
      error: 'Search failed',
    })
    expect(text(mounted.host.querySelector('.ds-command-palette__error'))).toBe('Search failed')
    expect(mounted.host.querySelector('.ds-command-palette__empty')).toBeNull()
    expect(mounted.host.querySelector('.ds-command-palette__error')!.getAttribute('role')).toBe(
      'alert',
    )
    expect(text(mounted.host.querySelector('[role=status]'))).toBe('')
    mounted.unmount()
  })

  test('an error keeps the rows that exist', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      error: 'Showing cached results',
    })
    expect(rowLabels(mounted.host)).toHaveLength(5)
    mounted.unmount()
  })
})

describe('DsCommandPalette result count', () => {
  test('announces the count, singular and plural', () => {
    const one = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS, query: 'one' })
    expect(text(one.host.querySelector('[role=status]'))).toBe('1 result')
    one.unmount()
    const all = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(text(all.host.querySelector('[role=status]'))).toBe('5 results')
    all.unmount()
  })

  test('announces no matches', () => {
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      query: 'zzz',
    })
    expect(text(mounted.host.querySelector('[role=status]'))).toBe('No matches')
    mounted.unmount()
  })

  test('the region is polite and visually hidden', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    const region = mounted.host.querySelector('[role=status]')!
    expect(region.getAttribute('aria-live')).toBe('polite')
    expect(region.className).toContain('sr-only')
    mounted.unmount()
  })
})

describe('DsCommandPalette announcement timing', () => {
  const status = (host: HTMLElement) => text(host.querySelector('[role=status]'))

  function live() {
    const state = reactive<Record<string, unknown>>({
      modelValue: true,
      groups: GROUPS,
      filter: 'none',
      loading: false,
    })
    return { state, mounted: mountComponent(DsCommandPalette, state) }
  }

  test('a changed count is announced 400 ms later, once, not per keystroke', async () => {
    vi.useFakeTimers()
    const { state, mounted } = live()
    expect(status(mounted.host)).toBe('5 results')
    state.groups = [{ items: [{ key: 'a', label: 'A' }] }]
    await nextTick()
    vi.advanceTimersByTime(300)
    state.groups = [
      {
        items: [
          { key: 'a', label: 'A' },
          { key: 'b', label: 'B' },
        ],
      },
    ]
    await nextTick()
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(status(mounted.host)).toBe('5 results')
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(status(mounted.host)).toBe('2 results')
    mounted.unmount()
    vi.useRealTimers()
  })

  test('nothing is announced while loading; the count follows once it ends', async () => {
    vi.useFakeTimers()
    const { state, mounted } = live()
    state.loading = true
    await nextTick()
    vi.advanceTimersByTime(1000)
    await nextTick()
    expect(status(mounted.host)).toBe('')
    state.loading = false
    await nextTick()
    vi.advanceTimersByTime(400)
    await nextTick()
    expect(status(mounted.host)).toBe('5 results')
    mounted.unmount()
    vi.useRealTimers()
  })
})

describe('DsCommandPalette secondary line and icon', () => {
  const RICH = [
    {
      items: [
        { key: 'a', label: 'Alpha', secondary: 'Task · 12 Nov', icon: 'i-lucide-check' },
        { key: 'b', label: 'Beta' },
      ],
    },
  ]

  test('a secondary line renders under the label, only on rows that have one', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: RICH })
    const secondary = [...mounted.host.querySelectorAll('.ds-command-palette__secondary')]
    expect(secondary.map((el) => text(el))).toEqual(['Task · 12 Nov'])
    mounted.unmount()
  })

  test('an icon renders in the lead column for every row once any row has one', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: RICH })
    const leads = mounted.host.querySelectorAll('.ds-command-palette__lead')
    expect(leads).toHaveLength(2)
    expect(leads[0]!.querySelector('i')).not.toBeNull()
    expect(leads[1]!.querySelector('i')).toBeNull()
    mounted.unmount()
  })

  test('the item-lead slot wins over the icon', () => {
    const mounted = mountComponent(
      DsCommandPalette,
      { modelValue: true, groups: RICH },
      { 'item-lead': () => h('b', 'mark') },
    )
    const first = mounted.host.querySelector('.ds-command-palette__lead')!
    expect(first.querySelector('b')).not.toBeNull()
    expect(first.querySelector('i')).toBeNull()
    mounted.unmount()
  })

  test('with neither, no lead column and no secondary line render', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.querySelector('.ds-command-palette__lead')).toBeNull()
    expect(mounted.host.querySelector('.ds-command-palette__secondary')).toBeNull()
    mounted.unmount()
  })
})

describe('DsCommandPalette modifiers on select', () => {
  const NO_MODS = { meta: false, ctrl: false, shift: false, alt: false }

  function recorded(extra: Record<string, unknown> = {}) {
    const calls: [string, unknown][] = []
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      onSelect: (key: string, mods: unknown) => calls.push([key, mods]),
      ...extra,
    })
    return { calls, mounted }
  }

  test('Enter carries the held modifier keys', () => {
    const { calls, mounted } = recorded({ activeKey: 'two' })
    press(mounted.host.querySelector('input')!, 'Enter', { metaKey: true })
    expect(calls).toEqual([['two', { ...NO_MODS, meta: true }]])
    mounted.unmount()
  })

  test('a plain Enter reports no modifiers', () => {
    const { calls, mounted } = recorded({ activeKey: 'one' })
    press(mounted.host.querySelector('input')!, 'Enter')
    expect(calls).toEqual([['one', NO_MODS]])
    mounted.unmount()
  })

  test('a click carries the modifiers too', () => {
    const { calls, mounted } = recorded()
    const row = mounted.host.querySelectorAll('.ds-command-palette__row')[2]!
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(calls).toEqual([['three', { ...NO_MODS, ctrl: true }]])
    mounted.unmount()
  })
})

describe('DsCommandPalette presentation', () => {
  test('the sheet adds phone-only classes; the modal adds none', () => {
    const sheet = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      presentation: 'sheet',
    })
    expect(sheet.host.querySelector('.ds-command-palette__list')!.className).toContain(
      'max-sm:flex-1',
    )
    expect(sheet.host.querySelector('.ds-command-palette__row')!.className).toContain(
      'max-sm:min-h-11',
    )
    sheet.unmount()
    const modal = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(modal.host.querySelector('.ds-command-palette__list')!.className).not.toContain('max-sm')
    expect(modal.host.querySelector('.ds-command-palette__row')!.className).not.toContain('max-sm')
    modal.unmount()
  })
})

const SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'records', label: 'Records', prefix: '/' },
  { key: 'commands', label: 'Commands', prefix: '>' },
  { key: 'pages', label: 'Pages' },
]

function scoped(extra: Record<string, unknown> = {}) {
  const state = reactive<Record<string, unknown>>({
    modelValue: true,
    groups: GROUPS,
    scopes: SCOPES,
    scope: null,
    query: '',
    ...extra,
  })
  Object.assign(state, {
    'onUpdate:scope': (value: string | null) => (state.scope = value),
    'onUpdate:query': (value: string) => (state.query = value),
  })
  const mounted = mountComponent(DsCommandPalette, state)
  return { state, mounted, input: mounted.host.querySelector('input')! }
}

const chips = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-scope]')]
const pressed = (host: HTMLElement) =>
  chips(host)
    .filter((el) => el.getAttribute('aria-pressed') === 'true')
    .map((el) => el.dataset.scope)

describe('DsCommandPalette scope chips', () => {
  test('no scopes, no chip row', () => {
    const mounted = mountComponent(DsCommandPalette, { modelValue: true, groups: GROUPS })
    expect(mounted.host.querySelector('.ds-command-palette__scopes')).toBeNull()
    mounted.unmount()
  })

  test('chips are a labelled group of toggle buttons, the first pressed by default', () => {
    const { mounted } = scoped()
    const group = mounted.host.querySelector('.ds-command-palette__scopes')!
    expect(group.getAttribute('role')).toBe('group')
    expect(group.getAttribute('aria-label')).toBe('Search in')
    expect(chips(mounted.host).map((el) => text(el))).toEqual([
      'All',
      'Records',
      'Commands',
      'Pages',
    ])
    expect(pressed(mounted.host)).toEqual(['all'])
    mounted.unmount()
  })

  test('the combobox and listbox semantics are untouched', () => {
    const { mounted } = scoped()
    expect(mounted.host.querySelector('[role=listbox]')).not.toBeNull()
    expect(mounted.host.querySelectorAll('[role=option]')).toHaveLength(5)
    mounted.unmount()
  })

  test('a click picks a chip and emits the scope', async () => {
    const { state, mounted } = scoped()
    chips(mounted.host)[2]!.click()
    await nextTick()
    expect(state.scope).toBe('commands')
    expect(pressed(mounted.host)).toEqual(['commands'])
    mounted.unmount()
  })

  test('the group is a roving tabindex: one tab stop, on the active chip', async () => {
    const { mounted } = scoped({ scope: 'commands' })
    expect(chips(mounted.host).map((el) => el.tabIndex)).toEqual([-1, -1, 0, -1])
    mounted.unmount()
  })

  test('a scope that names no chip becomes the first chip, and arrows go on from it', async () => {
    const { state, mounted } = scoped({ scope: 'gone' })
    expect(chips(mounted.host).map((el) => el.tabIndex)).toEqual([0, -1, -1, -1])
    expect(state.scope).toBe('all')
    expect(pressed(mounted.host)).toEqual(['all'])
    press(chips(mounted.host)[0]!, 'ArrowRight')
    await nextTick()
    expect(state.scope).toBe('records')
    mounted.unmount()
  })

  test('Tab is never cancelled in the field, so focus can reach the chips and leave', () => {
    const { mounted, input } = scoped()
    for (const init of [{}, { shiftKey: true }]) {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
        ...init,
      })
      input.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    mounted.unmount()
  })

  test('arrows move between the chips, wrap, and select; Home and End jump', async () => {
    const { state, mounted } = scoped()
    const first = chips(mounted.host)[0]!
    const seen: unknown[] = []
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'End', 'ArrowRight', 'Home']) {
      press(first, key)
      await nextTick()
      seen.push(state.scope)
    }
    expect(seen).toEqual(['records', 'commands', 'records', 'pages', 'all', 'all'])
    mounted.unmount()
  })

  test('an arrow with a modifier held is left alone', () => {
    const { state, mounted } = scoped()
    press(chips(mounted.host)[0]!, 'ArrowRight', { altKey: true })
    expect(state.scope).toBe('all')
    mounted.unmount()
  })

  test('an arrow on a chip is cancelled, other keys are not', () => {
    const { mounted } = scoped()
    const chip = chips(mounted.host)[0]!
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    chip.dispatchEvent(arrow)
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    chip.dispatchEvent(tab)
    expect([arrow.defaultPrevented, tab.defaultPrevented]).toEqual([true, false])
    mounted.unmount()
  })

  test('a null scope becomes the first chip key on mount, so the model matches the chip shown', () => {
    const { state, mounted } = scoped()
    expect(state.scope).toBe('all')
    expect(pressed(mounted.host)).toEqual(['all'])
    mounted.unmount()
  })

  test('a scope set by the caller is kept', () => {
    const { state, mounted } = scoped({ scope: 'pages' })
    expect(state.scope).toBe('pages')
    mounted.unmount()
  })
})

describe('DsCommandPalette scope prefixes and keys', () => {
  /** Type one character as the browser would: `beforeinput`, then the value changes. */
  function type(input: HTMLInputElement, data: string, init: InputEventInit = {}) {
    const event = new InputEvent('beforeinput', {
      data,
      inputType: 'insertText',
      bubbles: true,
      cancelable: true,
      ...init,
    })
    input.dispatchEvent(event)
    return event
  }

  test('a prefix typed first into an empty field selects its chip and is not inserted', async () => {
    const { state, mounted, input } = scoped()
    const event = type(input, '>')
    await nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(state.scope).toBe('commands')
    mounted.unmount()
  })

  test('a prefix typed after other text is plain text', async () => {
    const { state, mounted, input } = scoped()
    input.value = 'a'
    const event = type(input, '/')
    await nextTick()
    expect(event.defaultPrevented).toBe(false)
    expect(state.scope).toBe('all')
    mounted.unmount()
  })

  test('paste and IME composition never select a chip', async () => {
    const { state, mounted, input } = scoped()
    const pasted = type(input, '>', { inputType: 'insertFromPaste' })
    const composing = type(input, '>', { inputType: 'insertCompositionText' })
    const flagged = type(input, '>', { isComposing: true })
    await nextTick()
    expect([pasted, composing, flagged].map((e) => e.defaultPrevented)).toEqual([
      false,
      false,
      false,
    ])
    expect(state.scope).toBe('all')
    mounted.unmount()
  })

  test('a programmatic query change is never read as a prefix', async () => {
    const { state, mounted } = scoped()
    state.query = '> new'
    await wait()
    await nextTick()
    expect(state.scope).toBe('all')
    expect(state.query).toBe('> new')
    mounted.unmount()
  })

  test('once its chip is active, the prefix character types normally: /usr/bin', async () => {
    const { state, mounted, input } = scoped()
    type(input, '/')
    await nextTick()
    expect(state.scope).toBe('records')
    const second = type(input, '/')
    expect(second.defaultPrevented).toBe(false)
    mounted.unmount()
  })

  test('⌫ in an empty field returns to the first chip and still emits backspace-empty', async () => {
    let fired = 0
    const { state, mounted, input } = scoped({ scope: 'pages', onBackspaceEmpty: () => fired++ })
    press(input, 'Backspace')
    await nextTick()
    expect(state.scope).toBe('all')
    expect(fired).toBe(1)
    mounted.unmount()
  })

  test('opening does not reset the scope the caller set', async () => {
    const { state, mounted } = scoped({ modelValue: false, scope: 'records' })
    state.modelValue = true
    await nextTick()
    expect(state.scope).toBe('records')
    mounted.unmount()
  })
})

describe('DsCommandPalette filter="none" active row', () => {
  const RANKED = (keys: string[]) => [{ items: keys.map((key) => ({ key, label: key })) }]

  function ranked(keys: string[]) {
    const state = reactive<Record<string, unknown>>({
      modelValue: true,
      groups: RANKED(keys),
      filter: 'none',
      query: 'a',
      activeKey: keys[0],
    })
    Object.assign(state, { 'onUpdate:activeKey': (v: string | null) => (state.activeKey = v) })
    return { state, mounted: mountComponent(DsCommandPalette, state) }
  }

  test('new rows for a new query put the active row on the top hit', async () => {
    const { state, mounted } = ranked(['x', 'y', 'z'])
    state.activeKey = 'z'
    state.groups = RANKED(['q', 'z', 'y'])
    await waitFor(() => state.activeKey === 'q', 'the top hit of the new ranking')
    mounted.unmount()
  })

  test('a changed query with the same rows also returns to the top hit', async () => {
    const { state, mounted } = ranked(['x', 'y'])
    state.activeKey = 'y'
    state.query = 'ab'
    await waitFor(() => state.activeKey === 'x', 'the top hit after the query change')
    mounted.unmount()
  })

  test('the back gesture closes the palette', async () => {
    const made: { onclose: (() => void) | null; destroy: () => void }[] = []
    vi.stubGlobal(
      'CloseWatcher',
      class {
        onclose: (() => void) | null = null
        oncancel = null
        constructor() {
          made.push(this)
        }
        destroy() {}
      },
    )
    window.matchMedia = (() => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    })) as never
    const updates: boolean[] = []
    const mounted = mountComponent(DsCommandPalette, {
      modelValue: true,
      groups: GROUPS,
      'onUpdate:modelValue': (v: boolean) => updates.push(v),
    })
    await nextTick()

    made.at(-1)!.onclose!()

    expect(updates).toEqual([false])
    mounted.unmount()
    vi.unstubAllGlobals()
  })
})
