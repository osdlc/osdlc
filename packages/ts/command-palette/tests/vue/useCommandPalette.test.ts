// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  computed,
  defineComponent,
  h,
  nextTick,
  reactive,
  ref,
  shallowRef,
  watch,
  type Ref,
} from 'vue'

import type { PaletteGroup, PaletteItem } from '../../src/index.ts'
import { useCommandPalette, type UseCommandPaletteOptions } from '../../src/vue/index.ts'
import { mount, press } from './mount.ts'

const item = (key: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({
  key,
  label: key,
  ...extra,
})
const NUMBERS = ['one', 'two', 'three', 'four', 'five']
const GROUPS: PaletteGroup[] = [{ label: 'Actions', items: NUMBERS.map((key) => item(key)) }]
const SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'records', label: 'Records', prefix: '/' },
  { key: 'commands', label: 'Commands', prefix: '>' },
]

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

type Options = Partial<UseCommandPaletteOptions>

/** The smallest markup over the composable. It stays mounted while closed, unlike a real modal. */
function setup(options: Options = {}) {
  const open = options.open ?? ref(true)
  const selected: unknown[] = []
  let palette!: ReturnType<typeof useCommandPalette>
  const component = defineComponent(() => {
    palette = useCommandPalette({
      groups: GROUPS,
      onSelect: (row, modifiers) => selected.push([row.key, modifiers]),
      ...options,
      open,
    })
    const { query } = palette
    return () =>
      h('div', [
        h('input', {
          ...palette.getInputProps(),
          value: query.value,
          onInput: (event: Event) => (query.value = (event.target as HTMLInputElement).value),
        }),
        h(
          'div',
          { ...palette.getScopeGroupProps(), class: 'scopes' },
          SCOPES.map((scope) => h('button', palette.getScopeProps(scope), scope.label)),
        ),
        h(
          'div',
          { ...palette.getListProps(), class: 'list' },
          palette.groups.value.map((group, index) =>
            h('div', palette.getGroupProps(group, index), [
              group.label && h('div', palette.getGroupLabelProps(index), group.label),
              group.items.map((row) => h('div', palette.getOptionProps(row), row.label)),
            ]),
          ),
        ),
        h('div', palette.getStatusProps(), palette.announcement.value),
      ])
  })
  const { host, unmount } = mount(component)
  cleanups.push(unmount)
  const input = host.querySelector('input')!
  return {
    host,
    input,
    open,
    selected,
    palette,
    unmount,
    chips: [...host.querySelectorAll<HTMLElement>('.scopes button')],
    options: () => [...host.querySelectorAll<HTMLElement>('[role=option]')],
    status: () => host.querySelector('[role=status]')!.textContent,
    async type(text: string) {
      input.value = text
      input.dispatchEvent(new Event('input'))
      await nextTick()
    },
  }
}

const NO_MODIFIERS = { meta: false, ctrl: false, shift: false, alt: false }

describe('moving and choosing', () => {
  test('arrows enter from their end, wrap, and stay in the field', () => {
    const { input, palette } = setup()
    expect(press(input, 'ArrowUp').defaultPrevented).toBe(true)
    expect(palette.activeKey.value).toBe('five')
    press(input, 'ArrowDown')
    expect(palette.activeKey.value).toBe('one')
    press(input, 'ArrowUp')
    expect(palette.activeKey.value).toBe('five')
  })

  test('arrows with a modifier, or during composition, belong to the field', () => {
    const { input, palette } = setup()
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { isComposing: true },
    ])
      expect(press(input, 'ArrowDown', init).defaultPrevented).toBe(false)
    expect(palette.activeKey.value).toBe('one')
  })

  test('arrows skip disabled rows', () => {
    const groups = [{ items: [item('a'), item('b', { disabled: true }), item('c')] }]
    const { input, palette } = setup({ groups, activeKey: ref('a') })
    press(input, 'ArrowDown')
    expect(palette.activeKey.value).toBe('c')
  })

  test('an arrow scrolls the new active row into view', () => {
    const { input, options } = setup()
    const scroll = vi.fn()
    options()[4]!.scrollIntoView = scroll
    press(input, 'ArrowUp')
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  test('typing scrolls the new active row into view, but rows that arrive later do not', async () => {
    const rows = (...keys: string[]) => [{ items: keys.map((key) => item(key)) }]
    const groups = shallowRef(rows('a', 'b', 'c'))
    const { options, palette, type } = setup({ groups, filter: 'none', activeKey: ref('c') })
    const scroll = vi.fn()
    options()[0]!.scrollIntoView = scroll
    await type('x')
    await nextTick()
    expect(palette.activeKey.value).toBe('a')
    expect(scroll).toHaveBeenCalledTimes(1)
    groups.value = rows('a', 'b', 'c', 'd')
    await nextTick()
    await nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  test('typing also scrolls to an active row that stays the same', async () => {
    const groups = [{ items: [item('xa'), item('xc')] }]
    const { options, palette, type } = setup({ groups, activeKey: ref('xc') })
    const scroll = vi.fn()
    options()[1]!.scrollIntoView = scroll
    await type('x')
    await nextTick()
    expect(palette.activeKey.value).toBe('xc')
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  test('Enter chooses the active row with the held modifiers, then closes', () => {
    const { input, open, selected } = setup({ activeKey: ref('two') })
    expect(press(input, 'Enter', { metaKey: true }).defaultPrevented).toBe(true)
    expect(selected).toEqual([['two', { ...NO_MODIFIERS, meta: true }]])
    expect(open.value).toBe(false)
  })

  test('a click chooses its row', () => {
    const { options, selected, open } = setup()
    options()[2]!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(selected).toEqual([['three', { ...NO_MODIFIERS, ctrl: true }]])
    expect(open.value).toBe(false)
  })

  test('a disabled row is not chosen by Enter or click, nor activated by the pointer', () => {
    const groups = [{ items: [item('a', { disabled: true }), item('b')] }]
    const { input, options, open, selected, palette } = setup({ groups, activeKey: ref('a') })
    press(input, 'Enter')
    options()[0]!.click()
    expect(selected).toEqual([])
    expect(open.value).toBe(true)
    options()[1]!.dispatchEvent(new Event('pointermove'))
    options()[0]!.dispatchEvent(new Event('pointermove'))
    expect(palette.activeKey.value).toBe('b')
  })

  test('Enter during composition chooses nothing', () => {
    const { input, selected } = setup({ activeKey: ref('one') })
    press(input, 'Enter', { keyCode: 229 })
    expect(selected).toEqual([])
  })

  test('Escape closes, except during composition', () => {
    const { input, open } = setup()
    press(input, 'Escape', { isComposing: true })
    expect(open.value).toBe(true)
    press(input, 'Escape')
    expect(open.value).toBe(false)
  })
})

describe('which row is active', () => {
  test('opening clears the query and activates the first row that can be chosen', async () => {
    const groups = [{ items: [item('a', { disabled: true }), item('b')] }]
    const { open, palette } = setup({ groups, open: ref(false), query: ref('old') })
    open.value = true
    await nextTick()
    expect(palette.query.value).toBe('')
    expect(palette.activeKey.value).toBe('b')
  })

  test('opening is right even when the query ref still reads the old search', async () => {
    // As a `defineModel` ref bound by a parent does until that parent renders.
    const stored = ref('three')
    const query = computed({ get: () => stored.value, set: () => {} }) as Ref<string>
    const { open, palette } = setup({ open: ref(false), query })
    open.value = true
    await nextTick()
    expect(palette.activeKey.value).toBe('one')
  })

  test('the local filter keeps the active row while it is listed', async () => {
    const { palette, type } = setup({ activeKey: ref('three') })
    await type('t')
    expect(palette.items.value.map((row) => row.key)).toEqual(['two', 'three'])
    expect(palette.activeKey.value).toBe('three')
    await type('tw')
    expect(palette.activeKey.value).toBe('two')
  })

  test('with ranked rows and no row picked, new rows or a new query return to the top hit', async () => {
    const rows = (...keys: string[]) => [{ items: keys.map((key) => item(key)) }]
    const groups = shallowRef(rows('x', 'y', 'z'))
    const { palette, type } = setup({ groups, filter: 'none', activeKey: ref('z') })
    groups.value = rows('q', 'z')
    await nextTick()
    expect(palette.activeKey.value).toBe('q')
    palette.activeKey.value = 'z'
    await type('ab')
    expect(palette.activeKey.value).toBe('q')
  })

  test('a row that is disabled in place stops being active', async () => {
    const groups = reactive([{ items: [item('x'), item('y')] }])
    const { palette } = setup({ groups, activeKey: ref('y') })
    groups[0]!.items[1]!.disabled = true
    await nextTick()
    expect(palette.activeKey.value).toBe('x')
  })

  test('the same ranked rows in new objects keep the active row', async () => {
    const groups = shallowRef([{ items: [item('x'), item('y')] }])
    const { palette } = setup({ groups, filter: 'none', activeKey: ref('y') })
    groups.value = [{ items: [item('x'), item('y')] }]
    await nextTick()
    expect(palette.activeKey.value).toBe('y')
  })

  test('Enter acts on rows that changed in the same tick', () => {
    const groups = shallowRef([{ items: [item('old')] }])
    const { input, selected } = setup({ groups, filter: 'none', activeKey: ref('old') })
    groups.value = [{ items: [item('new'), item('old')] }]
    press(input, 'Enter')
    expect(selected).toEqual([['new', NO_MODIFIERS]])
  })

  test('a debounced search can catch up on Enter from a capture handler around the input', () => {
    const searched = ref('')
    const groups = () => [{ items: [item(searched.value ? 'hit' : 'recent')] }]
    const { host, input, selected } = setup({ groups, filter: 'none', activeKey: ref('recent') })
    host.addEventListener('keydown', () => (searched.value = 'typed'), { capture: true })
    press(input, 'Enter')
    expect(selected).toEqual([['hit', NO_MODIFIERS]])
  })

  const ranked = (...keys: string[]) => [{ items: keys.map((key) => item(key)) }]
  const point = (target: HTMLElement) =>
    target.dispatchEvent(new Event('pointermove', { bubbles: true }))

  describe('mounted already open', () => {
    test('the first row that can be chosen is active, and Enter chooses it', () => {
      const groups = [{ items: [item('a', { disabled: true }), item('b')] }]
      const { input, options, selected } = setup({ groups })
      expect(options()[1]!.dataset.active).toBe('')
      press(input, 'Enter')
      expect(selected).toEqual([['b', NO_MODIFIERS]])
    })

    test("the caller's active key and query are kept", () => {
      const { palette } = setup({ activeKey: ref('three'), query: ref('t') })
      expect(palette.activeKey.value).toBe('three')
      expect(palette.query.value).toBe('t')
      expect(setup({ query: ref('t') }).palette.activeKey.value).toBe('two')
    })

    test('the first row becomes active when rows arrive', async () => {
      const groups = shallowRef<PaletteGroup[]>([])
      const activeKey = ref<string | null>(null)
      setup({ groups, filter: 'none', activeKey })
      expect(activeKey.value).toBeNull()
      groups.value = ranked('x', 'y')
      await nextTick()
      expect(activeKey.value).toBe('x')
    })

    test('mounted closed, no row is active until it opens', () => {
      expect(setup({ open: ref(false) }).palette.activeKey.value).toBeNull()
    })
  })

  describe('ranked rows that change after a row was picked', () => {
    test.each([
      ['an arrow key', (s: ReturnType<typeof setup>) => void press(s.input, 'ArrowDown')],
      ['the pointer', (s: ReturnType<typeof setup>) => void point(s.options()[1]!)],
    ])(
      'picked by %s, it stays active through a reorder and added rows',
      async (_by, pickSecond) => {
        const groups = shallowRef(ranked('a', 'b', 'c'))
        const view = setup({ groups, filter: 'none' })
        pickSecond(view)
        for (const keys of ['cab', 'cabd', 'xcyabd']) {
          groups.value = ranked(...keys)
          await nextTick()
          expect(view.palette.activeKey.value).toBe('b')
        }
        press(view.input, 'Enter')
        expect(view.selected).toEqual([['b', NO_MODIFIERS]])
      },
    )

    test('rows that change in the same tick as Enter or an arrow do not lose it', () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, palette, selected } = setup({ groups, filter: 'none' })
      press(input, 'ArrowDown')
      groups.value = ranked('b', 'c', 'a')
      press(input, 'ArrowDown')
      expect(palette.activeKey.value).toBe('c')
      groups.value = ranked('x', 'c')
      press(input, 'Enter')
      expect(selected).toEqual([['c', NO_MODIFIERS]])
    })

    test('it holds when the active key is bound to a parent', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, palette } = setup({ groups, filter: 'none', activeKey: lagging('a') })
      press(input, 'ArrowDown')
      groups.value = ranked('c', 'a', 'b')
      await nextTick()
      await nextTick()
      expect(palette.activeKey.value).toBe('b')
    })

    test('once it is gone or disabled, the top hit is active and follows the ranking again', async () => {
      for (const rows of [
        ranked('a', 'c'),
        [{ items: [item('a'), item('b', { disabled: true })] }],
      ]) {
        const groups = shallowRef<PaletteGroup[]>(ranked('a', 'b', 'c'))
        const { input, palette } = setup({ groups, filter: 'none' })
        press(input, 'ArrowDown')
        groups.value = rows
        await nextTick()
        expect(palette.activeKey.value).toBe('a')
        groups.value = ranked('b', 'a')
        await nextTick()
        expect(palette.activeKey.value).toBe('b')
      }
    })

    test('typing forgets it, also for results that arrive later', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, palette, type } = setup({ groups, filter: 'none' })
      press(input, 'ArrowDown')
      await type('q')
      expect(palette.activeKey.value).toBe('a')
      groups.value = ranked('c', 'b', 'a')
      await nextTick()
      expect(palette.activeKey.value).toBe('c')
    })

    test('another scope forgets it, but a row picked under that scope is kept', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const scope = ref<string | null>('all')
      const { input, palette } = setup({ groups, filter: 'none', scopes: SCOPES, scope })
      press(input, 'ArrowDown')
      scope.value = 'records'
      await nextTick()
      groups.value = ranked('c', 'b')
      await nextTick()
      expect(palette.activeKey.value).toBe('c')
      scope.value = 'commands'
      press(input, 'ArrowDown')
      groups.value = ranked('x', 'c', 'b')
      await nextTick()
      expect(palette.activeKey.value).toBe('b')
    })

    test('a finger that moves over a row, as when scrolling, changes nothing', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, options, palette } = setup({ groups, filter: 'none' })
      const touch = (index: number) =>
        options()[index]!.dispatchEvent(
          Object.assign(new Event('pointermove'), { pointerType: 'touch' }),
        )
      touch(1)
      expect(palette.activeKey.value).toBe('a')
      press(input, 'ArrowDown')
      touch(2)
      groups.value = ranked('c', 'a', 'b')
      await nextTick()
      expect(palette.activeKey.value).toBe('b')
    })

    test('reopening forgets it', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, open, palette } = setup({ groups, filter: 'none' })
      press(input, 'ArrowDown')
      press(input, 'Escape')
      await nextTick()
      open.value = true
      await nextTick()
      groups.value = ranked('c', 'b', 'a')
      await nextTick()
      expect(palette.activeKey.value).toBe('c')
    })

    test('it scrolls back into view when rows push it away from the arrow keys only', async () => {
      const groups = shallowRef(ranked('a', 'b', 'c'))
      const { input, options } = setup({ groups, filter: 'none' })
      const scrolled: string[] = []
      const watchRows = () => {
        for (const row of options()) row.scrollIntoView = () => scrolled.push(row.textContent!)
      }
      press(input, 'ArrowDown')
      watchRows()
      groups.value = ranked('a', 'b', 'c', 'd')
      await nextTick()
      await nextTick()
      expect(scrolled).toEqual([])
      watchRows()
      groups.value = ranked('d', 'a', 'b', 'c')
      await nextTick()
      await nextTick()
      expect(scrolled).toEqual(['b'])
      watchRows()
      point(options()[3]!)
      groups.value = ranked('c', 'd', 'a', 'b')
      await nextTick()
      await nextTick()
      expect(scrolled).toEqual(['b'])
    })
  })

  describe('onBeforeAct', () => {
    function debounced() {
      const searched = ref('')
      const query = ref('')
      const onBeforeAct = vi.fn(() => void (searched.value = query.value))
      const groups = () => ranked(...(searched.value ? ['x', 'y', 'z'] : ['a', 'b', 'c']))
      return { ...setup({ groups, query, filter: 'none', onBeforeAct }), onBeforeAct }
    }

    test('Enter chooses from the rows it produced', async () => {
      const { input, selected, type } = debounced()
      await type('q')
      press(input, 'Enter')
      expect(selected).toEqual([['x', NO_MODIFIERS]])
    })

    test('an arrow, or a button that calls move, steps from the top hit it produced', async () => {
      for (const act of ['arrow', 'move']) {
        const { input, palette, type } = debounced()
        await type('q')
        if (act === 'arrow') press(input, 'ArrowDown')
        else palette.move(1)
        expect(palette.activeKey.value).toBe('y')
        await nextTick()
        expect(palette.activeKey.value).toBe('y')
      }
    })

    test('a row pointed at since typing is kept while the new rows have it', async () => {
      const searched = ref('')
      const query = ref('')
      const groups = () => ranked(...(searched.value ? ['x', 'b'] : ['a', 'b', 'c']))
      const onBeforeAct = () => void (searched.value = query.value)
      const view = setup({ groups, query, filter: 'none', onBeforeAct })
      await view.type('q')
      point(view.options()[1]!)
      press(view.input, 'Enter')
      expect(view.selected).toEqual([['b', NO_MODIFIERS]])
    })

    test('it does not run for a composing key, an arrow with a modifier or another key', () => {
      const { input, onBeforeAct } = debounced()
      press(input, 'Enter', { isComposing: true })
      press(input, 'ArrowDown', { isComposing: true })
      press(input, 'ArrowDown', { metaKey: true })
      press(input, 'a')
      press(input, 'Escape')
      expect(onBeforeAct).not.toHaveBeenCalled()
    })
  })

  /** A ref that reads its old value until the next tick, as one bound to a parent's model does. */
  function lagging(initial: string | null) {
    const stored = ref(initial)
    return computed({
      get: () => stored.value,
      set: (value) => void nextTick(() => (stored.value = value)),
    }) as Ref<string | null>
  }

  test('Enter and arrows act on new rows when the active key is bound to a parent', () => {
    for (const [key, expected] of [
      ['Enter', 'new'],
      ['ArrowDown', 'old'],
    ] as const) {
      const groups = shallowRef([{ items: [item('old')] }])
      const activeKey = lagging('old')
      const written = vi.spyOn(activeKey, 'value', 'set')
      const { input, selected } = setup({ groups, filter: 'none', activeKey })
      groups.value = [{ items: [item('new'), item('old')] }]
      press(input, key)
      if (key === 'Enter') expect(selected).toEqual([[expected, NO_MODIFIERS]])
      else expect(written).toHaveBeenLastCalledWith(expected)
    }
  })

  test('reopening moves a left-over active row back to the top hit', async () => {
    const { open, palette, input } = setup({ activeKey: ref('three') })
    press(input, 'Escape')
    await nextTick()
    expect(palette.activeKey.value).toBe('three')
    open.value = true
    await nextTick()
    expect(palette.activeKey.value).toBe('one')
  })

  test('reopening does so when only the active key is bound to a parent', async () => {
    const { input, open, options, palette, type } = setup({ activeKey: lagging(null) })
    await type('thr')
    await nextTick()
    expect(palette.activeKey.value).toBe('three')
    press(input, 'Escape')
    await nextTick()
    open.value = true
    await nextTick()
    await nextTick()
    expect(palette.activeKey.value).toBe('one')
    await nextTick()
    expect(options()[0]!.dataset.active).toBe('')
  })

  test('a query set in a post-flush watcher on open outlives the clearing', async () => {
    const { open, palette } = setup({ open: ref(false), query: ref('old') })
    watch(open, () => (palette.query.value = 'two'), { flush: 'post' })
    open.value = true
    await nextTick()
    await nextTick()
    expect(palette.query.value).toBe('two')
    expect(palette.activeKey.value).toBe('two')
  })

  test("a caller's ranker decides the rows and their order", async () => {
    const { palette, type } = setup({
      filter: (groups, query) => [
        { items: groups[0]!.items.filter((row) => row.key.endsWith(query)).toReversed() },
      ],
    })
    await type('e')
    expect(palette.items.value.map((row) => row.key)).toEqual(['five', 'three', 'one'])
    expect(palette.activeKey.value).toBe('five')
  })
})

describe('ARIA', () => {
  test('the input is a combobox that points at the active option of the listbox', () => {
    const { host, input, options } = setup({ activeKey: ref('two') })
    const list = host.querySelector('.list')!
    expect(input.getAttribute('role')).toBe('combobox')
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-controls')).toBe(list.id)
    expect(list.getAttribute('role')).toBe('listbox')
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[1]!.id)
    expect(options().map((el) => el.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
    ])
    expect(options().map((el) => el.dataset.active)).toEqual([
      undefined,
      '',
      undefined,
      undefined,
      undefined,
    ])
  })

  test('the active option follows arrows, the pointer and new rows', async () => {
    const { input, options, type } = setup()
    const active = () => {
      const selectedRows = options().filter((el) => el.getAttribute('aria-selected') === 'true')
      expect(selectedRows.map((el) => el.id)).toEqual([input.getAttribute('aria-activedescendant')])
      return selectedRows[0]!.textContent
    }
    press(input, 'ArrowDown')
    await nextTick()
    expect(active()).toBe('two')
    options()[3]!.dispatchEvent(new Event('pointermove'))
    await nextTick()
    expect(active()).toBe('four')
    await type('two')
    await nextTick()
    expect(active()).toBe('two')
  })

  test('the list has its name only while it has a role', async () => {
    const { host, type } = setup({ label: 'Commands' })
    const list = host.querySelector('.list')!
    expect(list.getAttribute('aria-label')).toBe('Commands')
    await type('zzz')
    expect(list.hasAttribute('aria-label')).toBe(false)
  })

  test('pressing the mouse on a row, a heading or a chip leaves focus in the input', () => {
    const { host, options, chips } = setup({ scopes: SCOPES })
    const heading = host.querySelector('.list [role=presentation]')!
    for (const el of [options()[0]!, heading, chips[1]!]) {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      el.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
  })

  test('keys that differ only in whitespace get different ids without whitespace', () => {
    const groups = [
      { items: ['a b', 'a-b', 'a%20b', 'a\tb', 'a\n0', 'a\u00a0'].map((key) => item(key)) },
    ]
    const ids = setup({ groups })
      .options()
      .map((el) => el.id)
    expect(new Set(ids).size).toBe(6)
    expect(ids.some((id) => /\s/.test(id))).toBe(false)
  })

  test('a labelled group is named by its label, an unlabelled one is no group', () => {
    const groups = [...GROUPS, { items: [item('six', { disabled: true })] }]
    const { host, options } = setup({ groups })
    const named = [...host.querySelectorAll('.list [role=group]')]
    expect(named).toHaveLength(1)
    const label = document.getElementById(named[0]!.getAttribute('aria-labelledby')!)
    expect(label?.textContent).toBe('Actions')
    expect(options()[5]!.getAttribute('aria-disabled')).toBe('true')
  })

  test('without rows the list is no listbox and the input points at nothing', () => {
    const { host, input } = setup({ query: ref('zzz'), activeKey: ref('one') })
    expect(host.querySelector('[role=listbox]')).toBeNull()
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  })

  test('while loading, the empty list is a busy listbox', () => {
    const { host } = setup({ groups: [], loading: true })
    expect(host.querySelector('[role=listbox]')!.getAttribute('aria-busy')).toBe('true')
  })
})

describe('the announced count', () => {
  beforeEach(() => void vi.useFakeTimers())
  const later = async (ms: number) => {
    vi.advanceTimersByTime(ms)
    await nextTick()
  }

  test('a new count waits until it has settled', async () => {
    const { status, type } = setup()
    expect(status()).toBe('5 results')
    await type('t')
    await later(300)
    await type('two')
    await later(300)
    expect(status()).toBe('5 results')
    await later(100)
    expect(status()).toBe('1 result')
  })

  test('loading and errors silence it at once, and it returns afterwards', async () => {
    const loading = ref(false)
    const hasError = ref(false)
    const { status } = setup({ loading, hasError })
    for (const flag of [loading, hasError]) {
      flag.value = true
      await nextTick()
      await nextTick()
      expect(status()).toBe('')
      flag.value = false
      await nextTick()
      await later(400)
      expect(status()).toBe('5 results')
    }
  })

  test('its text can be translated', () => {
    expect(setup({ countText: (count) => `${count} Treffer` }).status()).toBe('5 Treffer')
  })

  test('unmounting stops a waiting announcement', async () => {
    const { type, unmount } = setup()
    await type('two')
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('scope chips', () => {
  const pressed = (chips: HTMLElement[]) =>
    chips.map((chip) => chip.getAttribute('aria-pressed') === 'true')

  function typePrefix(input: HTMLInputElement, data: string) {
    const event = new InputEvent('beforeinput', {
      data,
      inputType: 'insertText',
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(event)
    return event
  }

  test('a scope that is null or unknown becomes the first chip, also later on', async () => {
    const scope = ref<string | null>(null)
    const { chips } = setup({ scopes: SCOPES, scope })
    expect(scope.value).toBe('all')
    expect(pressed(chips)).toEqual([true, false, false])
    scope.value = 'gone'
    await nextTick()
    expect(scope.value).toBe('all')
  })

  test('without chips the scope is left alone', () => {
    const scope = ref<string | null>('records')
    setup({ scope })
    expect(scope.value).toBe('records')
  })

  test('the chip row is named, and its name can be translated', () => {
    const name = (options: Options) =>
      setup({ scopes: SCOPES, ...options })
        .host.querySelector('.scopes')!
        .getAttribute('aria-label')
    expect(name({})).toBe('Search in')
    expect(name({ scopesLabel: 'Suchen in' })).toBe('Suchen in')
  })

  test('a click selects; only the active chip is a tab stop', async () => {
    const { chips, palette } = setup({ scopes: SCOPES })
    chips[2]!.click()
    await nextTick()
    expect(palette.scope.value).toBe('commands')
    expect(chips.map((chip) => chip.tabIndex)).toEqual([-1, -1, 0])
  })

  test('arrows select the next chip and move focus to it', async () => {
    const { chips, palette } = setup({ scopes: SCOPES })
    expect(press(chips[0]!, 'ArrowRight').defaultPrevented).toBe(true)
    await nextTick()
    await nextTick()
    expect(palette.scope.value).toBe('records')
    expect(document.activeElement).toBe(chips[1])
  })

  test('Escape on a chip closes the palette', () => {
    const { chips, open } = setup({ scopes: SCOPES })
    press(chips[1]!, 'Escape')
    expect(open.value).toBe(false)
  })

  test('in a shadow root, arrows still scroll the list and move between chips', async () => {
    const { host, input, chips, options } = setup({ scopes: SCOPES })
    const outer = document.createElement('div')
    document.body.append(outer)
    cleanups.push(() => outer.remove())
    const root = outer.attachShadow({ mode: 'open' })
    root.append(host)
    const scroll = vi.fn()
    options()[1]!.scrollIntoView = scroll
    press(input, 'ArrowDown')
    expect(scroll).toHaveBeenCalledTimes(1)
    press(chips[0]!, 'ArrowRight')
    await nextTick()
    await nextTick()
    expect(root.activeElement).toBe(chips[1])
  })

  test('in a shadow root, text entered before any key press scrolls the list', async () => {
    const { host, input, options, type } = setup({ activeKey: ref('one') })
    const outer = document.createElement('div')
    document.body.append(outer)
    cleanups.push(() => outer.remove())
    outer.attachShadow({ mode: 'open' }).append(host)
    const scroll = vi.fn()
    input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste' }))
    // The one row left may reuse any row's element.
    for (const option of options()) option.scrollIntoView = scroll
    await type('two')
    await nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  test('Tab, and arrows with a modifier such as ⌥← for Back, are not taken', () => {
    const { chips, palette } = setup({ scopes: SCOPES })
    expect(press(chips[0]!, 'Tab').defaultPrevented).toBe(false)
    expect(press(chips[0]!, 'ArrowLeft', { altKey: true }).defaultPrevented).toBe(false)
    expect(palette.scope.value).toBe('all')
  })

  test('a prefix in the empty field selects its chip and is not inserted; twice, it is text', () => {
    const { input, palette } = setup({ scopes: SCOPES })
    expect(typePrefix(input, '/').defaultPrevented).toBe(true)
    expect(palette.scope.value).toBe('records')
    expect(typePrefix(input, '/').defaultPrevented).toBe(false)
  })

  test('⌫ in an empty field returns to the first chip and reports it; with text it does not', async () => {
    const onBackspaceEmpty = vi.fn()
    const { input, palette, type } = setup({
      scopes: SCOPES,
      scope: ref('commands'),
      onBackspaceEmpty,
    })
    await type('a')
    press(input, 'Backspace')
    expect(palette.scope.value).toBe('commands')
    await type('')
    press(input, 'Backspace', { repeat: true })
    expect(palette.scope.value).toBe('commands')
    press(input, 'Backspace')
    expect(palette.scope.value).toBe('all')
    expect(onBackspaceEmpty).toHaveBeenCalledTimes(1)
  })
})
