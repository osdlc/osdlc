import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type Ref } from 'vue'
import NodeTreePane from '../src/NodeTreePane.vue'
import { branchKey, type TreeNode, type TreeRow } from '../src/useNodeTree.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

/**
 * The pane's rendered behaviour (focus, keys, windowing, ARIA), which only a
 * document can assert. Node row keys carry `branchKey`'s `\u0000` separator,
 * written as the escape and never as a literal control byte — a raw one makes
 * the source binary to git and hides the very character under test.
 */

// jsdom does not implement `scrollIntoView`, and `focusRow` calls it straight after focusing.
if (!('scrollIntoView' in Element.prototype)) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: () => {}, writable: true })
}

const item: ScopeTarget = { id: 'v1' }

function treeNode(address: string, kind: 'container' | 'leaf', hasChildren = false): TreeNode {
  return { address, parent: null, label: address, kind, hasChildren }
}

function keyOf(node: TreeNode): string {
  return `node\u0001${branchKey(item.id, node.address)}`
}

function nodeRow(node: TreeNode, depth = 0, expanded?: boolean): TreeRow<ScopeTarget> {
  return {
    key: keyOf(node),
    role: 'node',
    item,
    scopeId: item.id,
    depth,
    parent: null,
    label: node.label,
    node,
    ...(expanded === undefined ? {} : { expanded }),
  }
}

function mount(
  rows: Ref<TreeRow<ScopeTarget>[]>,
  props: Record<string, unknown> = {},
): { host: HTMLElement; stop: () => void } {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(
    defineComponent({ setup: () => () => h(NodeTreePane, { rows: rows.value, ...props }) }),
  )
  app.mount(host)
  return {
    host,
    stop: () => {
      app.unmount()
      host.remove()
    },
  }
}

const focusables = (host: HTMLElement): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>('[data-node-focus]'),
]

const roving = (host: HTMLElement): (string | undefined)[] =>
  focusables(host)
    .filter((el) => el.getAttribute('tabindex') === '0')
    .map((el) => el.dataset['nodeFocus'])

/** Poll a frame at a time until `test` holds, or throw naming what never arrived. */
async function until(what: string, test: () => boolean): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (test()) return
    await frame()
  }
  throw new Error(`never arrived: ${what}`)
}

const frame = (): Promise<void> =>
  new Promise((done) => {
    requestAnimationFrame(() => done())
  })

describe('roving tabindex', () => {
  test('stays on a row when the cursor row leaves the list', async () => {
    const alpha = treeNode('Alpha', 'container', true)
    const child = treeNode('Alpha/x', 'leaf')
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(alpha, 0, true), nodeRow(child, 1)])
    const { host, stop } = mount(rows)
    try {
      const childEl = focusables(host).find((el) => el.dataset['nodeFocus'] === keyOf(child))!
      childEl.focus()
      await nextTick()
      expect(roving(host)).toEqual([keyOf(child)])

      // Collapsing the parent by its triangle removes the child and leaves the
      // cursor naming a row that is gone — see `cursorKey` in
      // src/NodeTreePane.vue.
      rows.value = [nodeRow(alpha, 0, false)]
      await nextTick()
      expect(roving(host)).toEqual([keyOf(alpha)])
    } finally {
      stop()
    }
  })

  test('focusing host content in row-meta leaves the cursor where it was', async () => {
    const a = treeNode('a.md', 'leaf')
    const b = treeNode('b.md', 'leaf')
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(a), nodeRow(b)])
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(
      defineComponent({
        setup: () => () =>
          h(
            NodeTreePane,
            { rows: rows.value },
            {
              'row-meta': ({ row }: { row: TreeRow<ScopeTarget> }) =>
                h('input', { name: row.label }),
            },
          ),
      }),
    )
    app.mount(host)
    try {
      focusables(host)[0]!.focus()
      await nextTick()
      host.querySelector<HTMLInputElement>('input[name="b.md"]')!.focus()
      await nextTick()
      expect(roving(host)).toEqual([keyOf(a)])
    } finally {
      app.unmount()
      host.remove()
    }
  })
})

describe('arrow-key navigation', () => {
  test('ArrowDown moves DOM focus across the NUL byte every row key carries', async () => {
    const a = treeNode('a.md', 'leaf')
    const b = treeNode('b.md', 'leaf')
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(a), nodeRow(b)])
    const { host, stop } = mount(rows)
    try {
      const [first, second] = focusables(host)
      // No attribute selector can name this byte — see `focusTargetOf` in
      // src/NodeTreePane.vue.
      expect(first!.dataset['nodeFocus']).toContain('\u0000')

      first!.focus()
      await nextTick()
      host
        .querySelector('[role="tree"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await nextTick()
      await frame()
      await frame()
      expect(document.activeElement).toBe(second)
      expect(roving(host)).toEqual([keyOf(b)])
    } finally {
      stop()
    }
  })
})

describe('windowing', () => {
  // jsdom lays nothing out: give the scroller 440 px and each row 22 px, so a
  // window of about 20 rows (plus overscan) opens.
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!
  const rect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')!
  beforeAll(() => {
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true,
      get(this: Element) {
        return this.classList.contains('node-tree__list') ? 440 : 0
      },
    })
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const height = this.hasAttribute('data-node-row') ? 22 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 0, width: 0, height, bottom: height } as DOMRect
    }
  })
  afterAll(() => {
    Object.defineProperty(Element.prototype, 'clientHeight', clientHeight)
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', rect)
  })

  /** `n` leaves under one open folder: n + 1 rows. */
  function bigRows(n: number): TreeRow<ScopeTarget>[] {
    const folder = treeNode('big', 'container', true)
    const leaves = Array.from({ length: n }, (_, i) => {
      const row = nodeRow(treeNode(`big/${i}.md`, 'leaf'), 1)
      return { ...row, parent: 'big' }
    })
    return [nodeRow(folder, 0, true), ...leaves]
  }
  const mounted = (host: HTMLElement) => host.querySelectorAll('[data-node-row]').length
  const spacers = (host: HTMLElement) => [
    ...host.querySelectorAll<HTMLElement>('.node-tree__spacer'),
  ]

  test('a list under the threshold mounts every row and no spacer', async () => {
    const rows = ref(bigRows(50))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    try {
      await nextTick()
      expect(mounted(host)).toBe(51)
      expect(spacers(host)).toEqual([])
    } finally {
      stop()
    }
  })

  test('a long list mounts a window, with a spacer for the rest', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    try {
      await nextTick()
      const n = mounted(host)
      expect(n).toBeGreaterThan(0)
      expect(n).toBeLessThan(100)
      // The spacer is every unmounted row at its 22 px estimate.
      const [below] = spacers(host)
      expect(below!.style.height).toBe(`${(1001 - n) * 22}px`)
      expect(below!.getAttribute('aria-hidden')).toBe('true')
      // Each mounted row knows its list index.
      const indexes = [...host.querySelectorAll<HTMLElement>('[data-node-row]')].map((el) =>
        Number(el.dataset['index']),
      )
      expect(indexes).toEqual(Array.from({ length: n }, (_, i) => i))
    } finally {
      stop()
    }
  })

  test('treeitems carry their level, set size and position', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    try {
      await nextTick()
      const items = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      expect(items[0]!.getAttribute('aria-level')).toBe('1')
      expect(items[0]!.getAttribute('aria-setsize')).toBe('1')
      expect(items[2]!.getAttribute('aria-level')).toBe('2')
      expect(items[2]!.getAttribute('aria-setsize')).toBe('1000')
      expect(items[2]!.getAttribute('aria-posinset')).toBe('2')
    } finally {
      stop()
    }
  })

  test('the tree keeps a tab stop while the cursor row is out of the window', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    try {
      await nextTick()
      const first = focusables(host)[0]!
      first.focus()
      await nextTick()
      // Drop the first rows, as a collapse above the window would.
      const all = bigRows(1000)
      rows.value = [all[0]!, ...all.slice(500)]
      await nextTick()
      expect(roving(host)).toHaveLength(1)
    } finally {
      stop()
    }
  })

  test('End scrolls the last row into the window and focuses it', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    const list = host.querySelector<HTMLElement>('.node-tree__list')!
    // jsdom does not scroll: keep the offset and tell the window it moved.
    let top = 0
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 4 + 1001 * 22 + 16 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 440 })
    list.scrollTo = ((opts: ScrollToOptions) => {
      top = opts.top ?? top
      list.dispatchEvent(new Event('scroll'))
    }) as typeof list.scrollTo
    try {
      await nextTick()
      focusables(host)[0]!.focus()
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      for (let i = 0; i < 6; i++) await frame()
      const last = keyOf(treeNode('big/999.md', 'leaf'))
      expect((document.activeElement as HTMLElement).dataset['nodeFocus']).toBe(last)
      expect(roving(host)).toEqual([last])
    } finally {
      stop()
    }
  })

  test('the arrows keep working after the focused row scrolls out of the window', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    const list = host.querySelector<HTMLElement>('.node-tree__list')!
    let top = 0
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 4 + 1001 * 22 + 16 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 440 })
    list.scrollTo = ((opts: ScrollToOptions) => {
      top = opts.top ?? top
      list.dispatchEvent(new Event('scroll'))
    }) as typeof list.scrollTo
    try {
      await nextTick()
      focusables(host)[0]!.focus()
      // The wheel moves the window far down: the focused row unmounts.
      top = 500 * 22
      list.dispatchEvent(new Event('scroll'))
      for (let i = 0; i < 3; i++) await frame()
      const folderKey = keyOf(treeNode('big', 'container', true))
      expect(focusables(host).some((el) => el.dataset['nodeFocus'] === folderKey)).toBe(false)
      expect(document.activeElement).toBe(list)
      // ArrowDown carries on from the cursor row, scrolling back to it.
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      for (let i = 0; i < 6; i++) await frame()
      expect((document.activeElement as HTMLElement).dataset['nodeFocus']).toBe(
        keyOf(treeNode('big/0.md', 'leaf')),
      )
    } finally {
      stop()
    }
  })

  test('the arrows keep working after a focused disclosure triangle scrolls out of the window', async () => {
    const rows = ref(bigRows(1000))
    const { host, stop } = mount(rows, { virtualizeAt: 100 })
    const list = host.querySelector<HTMLElement>('.node-tree__list')!
    let top = 0
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 4 + 1001 * 22 + 16 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 440 })
    list.scrollTo = ((opts: ScrollToOptions) => {
      top = opts.top ?? top
      list.dispatchEvent(new Event('scroll'))
    }) as typeof list.scrollTo
    try {
      await nextTick()
      // A click on the folder's triangle focuses it in Chromium.
      host.querySelector<HTMLElement>('[data-node-disclosure]')!.focus()
      top = 500 * 22
      list.dispatchEvent(new Event('scroll'))
      await until('the focused row to unmount', () => !host.querySelector('[data-node-disclosure]'))
      await until('the list to take focus', () => document.activeElement === list)
    } finally {
      stop()
    }
  })

  test('rowBox places a row that is not mounted from the estimates', async () => {
    const rows = ref(bigRows(1000))
    const pane = ref<{ rowBox: (s: string, a: string) => { top: number; height: number } | null }>()
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(
      defineComponent({
        setup: () => () =>
          h(NodeTreePane, { ref: pane, rows: rows.value, virtualizeAt: 100 } as never),
      }),
    )
    app.mount(host)
    try {
      await nextTick()
      // The list's 4 px top padding, then 500 rows above it at 22 px each.
      expect(pane.value!.rowBox('v1', 'big/499.md')).toEqual({ top: 4 + 500 * 22, height: 22 })
      expect(pane.value!.rowBox('v1', 'nowhere')).toBeNull()
    } finally {
      app.unmount()
      host.remove()
    }
  })
})

describe('cursor and focusNode', () => {
  function mountWith(
    rows: Ref<TreeRow<ScopeTarget>[]>,
    events: { cursor: TreeRow<ScopeTarget>[]; activate: TreeRow<ScopeTarget>[] },
  ) {
    const pane = ref<{ focusNode: (s: string, a: string) => boolean }>()
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(
      defineComponent({
        setup: () => () =>
          h(NodeTreePane, {
            ref: pane,
            rows: rows.value,
            onCursor: (row: TreeRow<ScopeTarget>) => events.cursor.push(row),
            onActivate: (row: TreeRow<ScopeTarget>) => events.activate.push(row),
          } as never),
      }),
    )
    app.mount(host)
    return {
      host,
      pane,
      stop: () => {
        app.unmount()
        host.remove()
      },
    }
  }

  const noEvents = () => ({
    cursor: [] as TreeRow<ScopeTarget>[],
    activate: [] as TreeRow<ScopeTarget>[],
  })

  test('ArrowDown emits cursor with the next row; a click emits activate and no cursor', async () => {
    const a = treeNode('a.md', 'leaf')
    const b = treeNode('b.md', 'leaf')
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(a), nodeRow(b)])
    const events = noEvents()
    const { host, stop } = mountWith(rows, events)
    try {
      const [first, second] = focusables(host)
      first!.focus()
      await nextTick()
      const tree = host.querySelector('[role="tree"]')!
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      expect(events.cursor.map((r) => r.node?.address)).toEqual(['b.md'])
      // At the last row, ArrowDown moves nowhere and says nothing.
      await frame()
      await frame()
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      expect(events.cursor).toHaveLength(1)

      second!.click()
      expect(events.activate.map((r) => r.node?.address)).toEqual(['b.md'])
      expect(events.cursor).toHaveLength(1)
    } finally {
      stop()
    }
  })

  describe('middle button', () => {
    function mountPane(props: Record<string, unknown>) {
      const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(treeNode('a.md', 'leaf'))])
      const seen: [string, MouseEvent][] = []
      const host = document.createElement('div')
      document.body.append(host)
      const app = createApp(
        defineComponent({
          setup: () => () =>
            h(NodeTreePane, {
              rows: rows.value,
              ...props,
              onActivate: (_r: TreeRow<ScopeTarget>, e: MouseEvent) => seen.push(['activate', e]),
              onActivateAside: (_r: TreeRow<ScopeTarget>, e: MouseEvent) => seen.push(['aside', e]),
            } as never),
        }),
      )
      app.mount(host)
      const [body] = focusables(host)
      return { body: body!, seen, done: () => (app.unmount(), host.remove()) }
    }

    test('activate carries the click; a middle-click does nothing by default', () => {
      const { body, seen, done } = mountPane({})
      try {
        body.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
        body.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 })
        body.dispatchEvent(down)
        expect(down.defaultPrevented).toBe(false)
        expect(seen.map(([k, e]) => [k, e.type, e.metaKey])).toEqual([['activate', 'click', true]])
      } finally {
        done()
      }
    })

    test('with asideClick a middle-click emits activate-aside and holds off autoscroll', () => {
      const { body, seen, done } = mountPane({ asideClick: true })
      try {
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 })
        body.dispatchEvent(down)
        expect(down.defaultPrevented).toBe(true)
        body.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
        // A right-button auxclick is the context menu's.
        body.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 }))
        expect(seen.map(([k, e]) => [k, e.button])).toEqual([['aside', 1]])
      } finally {
        done()
      }
    })
  })

  test('Home, End and ArrowUp emit cursor too', async () => {
    const nodes = ['a.md', 'b.md', 'c.md'].map((n) => treeNode(n, 'leaf'))
    const rows = ref<TreeRow<ScopeTarget>[]>(nodes.map((n) => nodeRow(n)))
    const events = noEvents()
    const { host, stop } = mountWith(rows, events)
    try {
      focusables(host)[0]!.focus()
      await nextTick()
      const tree = host.querySelector('[role="tree"]')!
      const press = async (key: string) => {
        tree.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        await frame()
        await frame()
      }
      await press('End')
      await press('ArrowUp')
      await press('Home')
      expect(events.cursor.map((r) => r.node?.address)).toEqual(['c.md', 'b.md', 'a.md'])
    } finally {
      stop()
    }
  })

  test('focusNode focuses a row by scope item and address', async () => {
    const nodes = ['a.md', 'b.md'].map((n) => treeNode(n, 'leaf'))
    const rows = ref<TreeRow<ScopeTarget>[]>(nodes.map((n) => nodeRow(n)))
    const { host, pane, stop } = mountWith(rows, noEvents())
    try {
      await nextTick()
      expect(pane.value!.focusNode('v1', 'b.md')).toBe(true)
      expect(pane.value!.focusNode('v1', 'nowhere')).toBe(false)
      await frame()
      await frame()
      expect((document.activeElement as HTMLElement).dataset['nodeFocus']).toBe(keyOf(nodes[1]!))
      expect(roving(host)).toEqual([keyOf(nodes[1]!)])
    } finally {
      stop()
    }
  })

  test('ArrowRight on an open folder with no child rows stays put', async () => {
    const dir = treeNode('dir', 'container', true)
    const z = treeNode('z.md', 'leaf')
    const emptyRow: TreeRow<ScopeTarget> = {
      key: `empty\u0001${branchKey(item.id, 'dir')}`,
      role: 'empty',
      item,
      scopeId: item.id,
      depth: 1,
      parent: 'dir',
      label: 'Nothing here',
    }
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(dir, 0, true), emptyRow, nodeRow(z)])
    const events = noEvents()
    const { host, stop } = mountWith(rows, events)
    try {
      const [dirBody] = focusables(host)
      dirBody!.focus()
      await nextTick()
      const tree = host.querySelector('[role="tree"]')!
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await frame()
      await frame()
      expect(events.cursor).toEqual([])
      expect(document.activeElement).toBe(dirBody)
    } finally {
      stop()
    }
  })

  test('ArrowRight on an open folder moves to its first child', async () => {
    const dir = treeNode('dir', 'container', true)
    const child = { ...nodeRow(treeNode('dir/a.md', 'leaf'), 1), parent: 'dir' }
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(dir, 0, true), child])
    const events = noEvents()
    const { host, stop } = mountWith(rows, events)
    try {
      focusables(host)[0]!.focus()
      await nextTick()
      const tree = host.querySelector('[role="tree"]')!
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(events.cursor.map((r) => r.node?.address)).toEqual(['dir/a.md'])
    } finally {
      stop()
    }
  })

  test('disclosure triangles are no tab stops, and focusing one moves the cursor to its row', async () => {
    const nodes = ['a', 'b', 'c', 'd'].map((n) => treeNode(n, 'container', true))
    const rows = ref<TreeRow<ScopeTarget>[]>(nodes.map((n) => nodeRow(n, 0, false)))
    const { host, stop } = mountWith(rows, noEvents())
    try {
      await nextTick()
      const tabbable = [...host.querySelectorAll<HTMLElement>('button')].filter(
        (el) => el.tabIndex >= 0,
      )
      // The roving contract: one tab stop for the whole tree.
      expect(tabbable).toHaveLength(1)

      // A click on row c's triangle focuses it in Chromium.
      const twistOf = (address: string) =>
        host.querySelector<HTMLElement>(`[data-node-address="${address}"] [data-node-disclosure]`)!
      twistOf('c').focus()
      await nextTick()
      host
        .querySelector('[role="tree"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await until(
        'focus on row d',
        () => (document.activeElement as HTMLElement).dataset['nodeFocus'] === keyOf(nodes[3]!),
      )
    } finally {
      stop()
    }
  })
})

describe('tree role', () => {
  test('role=tree appears only while the list holds a treeitem', async () => {
    const error: TreeRow<ScopeTarget> = {
      key: 'error\u0001v1',
      role: 'error',
      item,
      scopeId: item.id,
      depth: 0,
      parent: null,
      label: 'boom',
      message: 'boom',
    }
    const rows = ref<TreeRow<ScopeTarget>[]>([error])
    const { host, stop } = mount(rows, { label: 'Vault' })
    const list = host.querySelector('.node-tree__list')!
    expect(list.hasAttribute('role')).toBe(false)
    expect(list.hasAttribute('aria-label')).toBe(false)
    // Focusable without a role, so a focused `more` row that scrolls out still has a home.
    expect(list.getAttribute('tabindex')).toBe('-1')

    rows.value = [nodeRow(treeNode('a', 'leaf'))]
    await nextTick()
    expect(list.getAttribute('role')).toBe('tree')
    expect(list.getAttribute('aria-label')).toBe('Vault')
    expect(list.getAttribute('tabindex')).toBe('-1')
    stop()
  })
})

describe('a more row that is loading', () => {
  test('keeps keyboard focus and ignores clicks', async () => {
    const more = (loading: boolean): TreeRow<ScopeTarget> => ({
      key: 'more\u0001v1',
      role: 'more',
      item,
      scopeId: item.id,
      depth: 0,
      parent: null,
      label: 'Load more',
      shown: 1,
      ...(loading ? { loading } : {}),
    })
    const asked: string[] = []
    const rows = ref<TreeRow<ScopeTarget>[]>([nodeRow(treeNode('a', 'leaf')), more(true)])
    const { host, stop } = mount(rows, {
      onLoadMore: (row: TreeRow<ScopeTarget>) => asked.push(row.key),
    })
    try {
      const button = host.querySelector<HTMLButtonElement>('[data-node-more]')!
      // A browser takes focus away from a button that becomes `disabled`, and gives it none.
      expect(button.disabled).toBe(false)
      expect(button.getAttribute('aria-disabled')).toBe('true')
      button.focus()
      expect(document.activeElement).toBe(button)
      button.click()
      expect(asked).toEqual([])

      rows.value = [rows.value[0]!, more(false)]
      await nextTick()
      expect(document.activeElement).toBe(button)
      expect(button.hasAttribute('aria-disabled')).toBe(false)
      button.click()
      expect(asked).toEqual([more(false).key])
    } finally {
      stop()
    }
  })
})

describe('keys that are not the tree’s', () => {
  const press = (el: Element, init: KeyboardEventInit): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(event)
    return event
  }

  test('an editable control in a slot keeps its arrows, Home and End', async () => {
    const rows = ref([nodeRow(treeNode('a', 'leaf')), nodeRow(treeNode('b', 'leaf'))])
    const moved: string[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const slotted = () => [
      h('input', { name: 'rename' }),
      h('textarea'),
      h('select'),
      h('div', { contenteditable: 'true' }, [h('b', 'rich')]),
      h('input', { type: 'checkbox' }),
      h('button', { class: 'pin' }),
      h('span', { contenteditable: 'false' }, 'plain'),
    ]
    const app = createApp(
      defineComponent({
        setup: () => () =>
          h(
            NodeTreePane,
            {
              rows: rows.value,
              onCursor: (row: TreeRow<ScopeTarget>) => moved.push(row.label),
            } as never,
            { 'row-meta': slotted },
          ),
      }),
    )
    app.mount(host)
    try {
      await nextTick()
      const row = host.querySelector('[data-node-row]')!
      for (const own of ['input[name]', 'textarea', 'select', '[contenteditable] b']) {
        for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'Home', 'End']) {
          expect([own, press(row.querySelector(own)!, { key }).defaultPrevented]).toEqual([
            own,
            false,
          ])
        }
      }
      expect(moved).toEqual([])

      // A slot that handled the key itself, as a menu does.
      const pin = row.querySelector('.pin')!
      pin.addEventListener('keydown', (event) => event.preventDefault(), { once: true })
      press(pin, { key: 'End' })
      expect(moved).toEqual([])

      // A control with no use for the arrows leaves them to the tree.
      for (const other of ['[type=checkbox]', '.pin', '[contenteditable=false]']) {
        expect(press(row.querySelector(other)!, { key: 'End' }).defaultPrevented).toBe(true)
      }
    } finally {
      app.unmount()
      host.remove()
    }
  })

  test('the pane keeps its keys inside a host’s own editor', async () => {
    const rows = ref([nodeRow(treeNode('a', 'leaf')), nodeRow(treeNode('b', 'leaf'))])
    const moved: string[] = []
    const { host, stop } = mount(rows, {
      onCursor: (row: TreeRow<ScopeTarget>) => moved.push(row.label),
    })
    try {
      host.setAttribute('contenteditable', 'true')
      press(focusables(host)[0]!, { key: 'ArrowDown' })
      expect(moved).toEqual(['b'])
    } finally {
      stop()
    }
  })

  test('a browser or system shortcut is not a move', async () => {
    const alpha = { ...treeNode('Alpha', 'container', true) }
    const rows = ref([nodeRow(alpha, 0, true), nodeRow(treeNode('b', 'leaf'))])
    const seen: string[] = []
    const { host, stop } = mount(rows, {
      onToggle: () => seen.push('toggle'),
      onCursor: () => seen.push('cursor'),
    })
    try {
      const first = focusables(host)[0]!
      first.focus()
      // Alt+Left is the browser's Back.
      expect(press(first, { key: 'ArrowLeft', altKey: true }).defaultPrevented).toBe(false)
      expect(press(first, { key: 'ArrowDown', metaKey: true }).defaultPrevented).toBe(false)
      expect(press(first, { key: 'End', ctrlKey: true }).defaultPrevented).toBe(false)
      expect(seen).toEqual([])
      expect(press(first, { key: 'ArrowLeft' }).defaultPrevented).toBe(true)
      expect(seen).toEqual(['toggle'])
    } finally {
      stop()
    }
  })
})

test('siblings under the address `` are not counted with the top level', async () => {
  const top = treeNode('', 'container', true)
  const child = { ...treeNode('/etc', 'leaf'), parent: '' }
  const rows = ref([nodeRow(top, 0, true), { ...nodeRow(child, 1), parent: '' }])
  const { host, stop } = mount(rows)
  try {
    const sizes = [...host.querySelectorAll('[role="treeitem"]')].map((el) =>
      el.getAttribute('aria-setsize'),
    )
    expect(sizes).toEqual(['1', '1'])
  } finally {
    stop()
  }
})
