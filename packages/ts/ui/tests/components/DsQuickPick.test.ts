/**
 * The keyboard contract quick entry is built on: `Enter` takes the top-ranked
 * row without any arrowing, `Esc` clears, and the tail rows hand the typed
 * text back rather than acting on it.
 *
 * The keyboard and tail-row suites take rows from `items`, so the ranking runs
 * locally with no async source to wait on; the `source` suites cover the
 * server-backed path.
 */
import { describe, expect, test } from 'vitest'
import { nextTick } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import type { QuickPickItem } from '../../app/utils/rankQuickPick'
import DsQuickPick from '../../app/components/DsQuickPick.vue'

const ITEMS: QuickPickItem[] = [
  { id: 'squat', label: 'Back Squat', secondary: 'Quads', useCount: 40 },
  { id: 'bench', label: 'Bench Press', secondary: 'Chest', lastUsedAt: '2026-09-06T18:00:00Z' },
  { id: 'row', label: 'Barbell Row', secondary: 'Back', lastUsedAt: '2026-09-07T18:00:00Z' },
]

function keydown(target: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

describe('DsQuickPick keyboard', () => {
  test('Enter picks the top-ranked row with no arrowing at all', async () => {
    const picked: (QuickPickItem | null)[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
    })

    const input = mounted.host.querySelector('input')!
    keydown(input, 'Enter')
    await nextTick()

    // `row` is the most recently used, so it is the top row.
    expect(picked.map((item) => item?.id)).toEqual(['row'])

    mounted.unmount()
  })

  test('the query narrows the list and Enter takes the new top row', async () => {
    const picked: (QuickPickItem | null)[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'bench')
    keydown(input, 'Enter')
    await nextTick()

    expect(picked.map((item) => item?.id)).toEqual(['bench'])

    mounted.unmount()
  })

  test('ArrowDown moves the active row and Enter takes that one', async () => {
    const picked: (QuickPickItem | null)[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
    })

    const input = mounted.host.querySelector('input')!
    keydown(input, 'ArrowDown')
    await nextTick()
    keydown(input, 'Enter')
    await nextTick()

    expect(picked.map((item) => item?.id)).toEqual(['bench'])

    mounted.unmount()
  })

  test('a modified ArrowDown is left to the text field', async () => {
    const mounted = mountComponent(DsQuickPick, { items: ITEMS })

    const input = mounted.host.querySelector('input')!
    expect(keydown(input, 'ArrowDown', { metaKey: true }).defaultPrevented).toBe(false)

    mounted.unmount()
  })

  test('Esc clears the query', async () => {
    const queries: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      'onUpdate:query': (value: string) => queries.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'bench')
    expect(input.value).toBe('bench')

    keydown(input, 'Escape')
    await nextTick()

    expect(input.value).toBe('')
    expect(queries.at(-1)).toBe('')

    mounted.unmount()
  })

  test('Esc with nothing typed clears the picked row instead', async () => {
    const picked: (QuickPickItem | null)[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      modelValue: ITEMS[0],
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
    })

    keydown(mounted.host.querySelector('input')!, 'Escape')
    await nextTick()

    expect(picked).toEqual([null])

    mounted.unmount()
  })

  test('Esc with nothing to clear is left unprevented for the host to cancel on', async () => {
    const picked: (QuickPickItem | null)[] = []
    const queries: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      modelValue: null,
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
      'onUpdate:query': (value: string) => queries.push(value),
    })

    const event = keydown(mounted.host.querySelector('input')!, 'Escape')
    await nextTick()

    expect(event.defaultPrevented).toBe(false)
    expect(picked).toEqual([])
    expect(queries).toEqual([])

    mounted.unmount()
  })

  test('Esc that clears something marks the event as handled', async () => {
    const mounted = mountComponent(DsQuickPick, { items: ITEMS })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'bench')
    const event = keydown(input, 'Escape')
    await nextTick()

    expect(event.defaultPrevented).toBe(true)

    mounted.unmount()
  })
})

describe('DsQuickPick tail rows', () => {
  test('neither tail row appears until something is typed', async () => {
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      createLabel: 'Create',
      onlineLabel: 'Search online',
    })

    expect(mounted.host.textContent).not.toContain('Create')
    expect(mounted.host.textContent).not.toContain('Search online')

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'chicken thigh')

    expect(mounted.host.textContent).toContain('Create “chicken thigh”')
    expect(mounted.host.textContent).toContain('Search online')

    mounted.unmount()
  })

  test('the tail rows emit the typed text and pick nothing', async () => {
    const created: string[] = []
    const online: string[] = []
    const picked: (QuickPickItem | null)[] = []
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      createLabel: 'Create',
      onlineLabel: 'Search online',
      onCreate: (query: string) => created.push(query),
      onOnline: (query: string) => online.push(query),
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    // Nothing in the fixture matches, so the two tail rows are the whole list.
    await type(input, 'chicken thigh')

    keydown(input, 'Enter')
    await nextTick()
    keydown(input, 'ArrowDown')
    await nextTick()
    keydown(input, 'Enter')
    await nextTick()

    expect(created).toEqual(['chicken thigh'])
    expect(online).toEqual(['chicken thigh'])
    expect(picked).toEqual([])

    mounted.unmount()
  })
})

describe('DsQuickPick source', () => {
  test('an async source supplies the rows and they are ranked, not refiltered', async () => {
    const asked: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      source: async (query: string) => {
        asked.push(query)
        // A fuzzy server match the local filter would have thrown away.
        return ITEMS
      },
    })

    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(asked).toEqual([''])

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'zzz')
    await Promise.resolve()
    await nextTick()

    expect(asked).toEqual(['', 'zzz'])
    expect(mounted.host.textContent).toContain('Barbell Row')

    mounted.unmount()
  })
})

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`never happened: ${what}`)
}

describe('DsQuickPick stale source rows', () => {
  test('Enter does not pick from rows fetched for an earlier query', async () => {
    const answers = new Map<string, (rows: QuickPickItem[]) => void>()
    const picked: (QuickPickItem | null)[] = []
    const created: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      source: (query: string) =>
        new Promise<QuickPickItem[]>((resolve) => answers.set(query, resolve)),
      createLabel: 'Create',
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
      onCreate: (query: string) => created.push(query),
    })

    await waitFor(() => answers.has(''), 'the mount-time request for ""')
    answers.get('')!(ITEMS)
    await waitFor(
      () => mounted.host.textContent?.includes('Barbell Row') ?? false,
      'the rows for ""',
    )

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'my new soup')
    keydown(input, 'Enter')
    await nextTick()

    expect(picked).toEqual([])
    expect(created).toEqual([])

    await waitFor(() => answers.has('my new soup'), 'the request for "my new soup"')
    answers.get('my new soup')!([])
    await waitFor(
      () => !(mounted.host.textContent?.includes('Barbell Row') ?? true),
      'the rows for "my new soup"',
    )
    keydown(input, 'Enter')
    await nextTick()

    expect(picked).toEqual([])
    expect(created).toEqual(['my new soup'])

    mounted.unmount()
  })
})

describe('DsQuickPick tail rows with stale source rows', () => {
  test('Enter on the Create row works while the source has failed for the query', async () => {
    const answers = new Map<
      string,
      { resolve: (rows: QuickPickItem[]) => void; reject: () => void }
    >()
    const picked: (QuickPickItem | null)[] = []
    const created: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      source: (query: string) =>
        new Promise<QuickPickItem[]>((resolve, reject) =>
          answers.set(query, { resolve, reject: () => reject(new Error('offline')) }),
        ),
      createLabel: 'Create',
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
      onCreate: (query: string) => created.push(query),
    })

    await waitFor(() => answers.has(''), 'the mount-time request for ""')
    answers.get('')!.resolve(ITEMS)
    await waitFor(
      () => mounted.host.textContent?.includes('Barbell Row') ?? false,
      'the rows for ""',
    )

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'my new soup')
    await waitFor(() => answers.has('my new soup'), 'the request for "my new soup"')
    answers.get('my new soup')!.reject()
    await new Promise((resolve) => setTimeout(resolve, 5))

    // The stale rows stay; ArrowUp wraps to the last entry, the Create row.
    keydown(input, 'ArrowUp')
    await nextTick()
    keydown(input, 'Enter')
    await nextTick()

    expect(picked).toEqual([])
    expect(created).toEqual(['my new soup'])

    mounted.unmount()
  })

  test('a highlighted Create row stays highlighted when fresh rows arrive', async () => {
    const answers = new Map<string, (rows: QuickPickItem[]) => void>()
    const picked: (QuickPickItem | null)[] = []
    const created: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      source: (query: string) =>
        new Promise<QuickPickItem[]>((resolve) => answers.set(query, resolve)),
      createLabel: 'Create',
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
      onCreate: (query: string) => created.push(query),
    })

    await waitFor(() => answers.has(''), 'the mount-time request for ""')
    answers.get('')!(ITEMS)
    await waitFor(
      () => mounted.host.textContent?.includes('Barbell Row') ?? false,
      'the rows for ""',
    )

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'soup')
    await waitFor(() => answers.has('soup'), 'the request for "soup"')
    // Three stale rows, then Create: ArrowUp wraps to Create.
    keydown(input, 'ArrowUp')
    await nextTick()

    answers.get('soup')!([
      ...ITEMS,
      { id: 'soup-a', label: 'Soup A' },
      { id: 'soup-b', label: 'Soup B' },
    ])
    await waitFor(
      () => mounted.host.textContent?.includes('Soup A') ?? false,
      'the rows for "soup"',
    )
    keydown(input, 'Enter')
    await nextTick()

    expect(picked).toEqual([])
    expect(created).toEqual(['soup'])

    mounted.unmount()
  })

  test('a highlighted source row resets to the top when the fresh rows are fewer', async () => {
    const answers = new Map<string, (rows: QuickPickItem[]) => void>()
    const picked: (QuickPickItem | null)[] = []
    const created: string[] = []
    const mounted = mountComponent(DsQuickPick, {
      source: (query: string) =>
        new Promise<QuickPickItem[]>((resolve) => answers.set(query, resolve)),
      createLabel: 'Create',
      'onUpdate:modelValue': (item: QuickPickItem | null) => picked.push(item),
      onCreate: (query: string) => created.push(query),
    })

    await waitFor(() => answers.has(''), 'the mount-time request for ""')
    answers.get('')!(ITEMS)
    await waitFor(
      () => mounted.host.textContent?.includes('Barbell Row') ?? false,
      'the rows for ""',
    )

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'soup')
    await waitFor(() => answers.has('soup'), 'the request for "soup"')
    // Three stale rows: arrow to the third.
    keydown(input, 'ArrowDown')
    await nextTick()
    keydown(input, 'ArrowDown')
    await nextTick()

    answers.get('soup')!([
      { id: 'soup-a', label: 'Soup A' },
      { id: 'soup-b', label: 'Soup B' },
    ])
    await waitFor(
      () => mounted.host.textContent?.includes('Soup A') ?? false,
      'the rows for "soup"',
    )
    keydown(input, 'Enter')
    await nextTick()

    // Index 2 is now the Create row; the highlight must have gone back to row 0.
    expect(created).toEqual([])
    expect(picked.map((item) => item?.id)).toEqual(['soup-a'])

    mounted.unmount()
  })
})

describe('DsQuickPick attributes', () => {
  test('a data hook lands on the input and a class stays on the wrapper', () => {
    const mounted = mountComponent(DsQuickPick, {
      items: ITEMS,
      class: 'w-64',
      'data-pick': '',
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.hasAttribute('data-pick')).toBe(true)
    expect(input.classList.contains('w-64')).toBe(false)
    expect(mounted.host.firstElementChild!.classList.contains('w-64')).toBe(true)

    mounted.unmount()
  })

  test('optionAttr stamps every row with its own id', () => {
    const mounted = mountComponent(DsQuickPick, { items: ITEMS, optionAttr: 'data-row' })

    const rows = [...mounted.host.querySelectorAll('[data-row]')]
    expect(rows.map((row) => row.getAttribute('data-row'))).toEqual(['row', 'bench', 'squat'])

    mounted.unmount()
  })
})

describe('DsQuickPick listbox', () => {
  test('with no entries the list is no listbox, so it owns no options', () => {
    const mounted = mountComponent(DsQuickPick, { items: [] })

    expect(mounted.host.querySelector('[role="listbox"]')).toBeNull()

    mounted.unmount()
  })

  test('with entries the list is a listbox', () => {
    const mounted = mountComponent(DsQuickPick, { items: ITEMS })

    expect(mounted.host.querySelector('[role="listbox"]')).not.toBeNull()

    mounted.unmount()
  })
})
