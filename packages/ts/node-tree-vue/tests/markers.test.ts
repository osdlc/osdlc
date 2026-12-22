import { describe, expect, test } from 'vitest'
import {
  createApp,
  defineComponent,
  h,
  nextTick,
  ref,
  shallowRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import NodeTreeMarker from '../src/NodeTreeMarker.vue'
import NodeTreePane from '../src/NodeTreePane.vue'
import { defineStaticSource, entriesFromPaths } from '../src/defineStaticSource.ts'
import { nextMarked, previousMarked, reveal, type RevealPane } from '../src/reveal.ts'
import { useMarkerRollup, type MarkerRollup } from '../src/useMarkerRollup.ts'
import {
  defineNodeSource,
  useNodeTree,
  type NodeSource,
  type TreeRow,
  type UseNodeTree,
} from '../src/useNodeTree.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

if (!('scrollIntoView' in Element.prototype)) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: () => {}, writable: true })
}

type Kind = 'added' | 'modified' | 'deleted'
const TONE: Record<Kind, 'success' | 'warning' | 'error'> = {
  added: 'success',
  modified: 'warning',
  deleted: 'error',
}

const item: ScopeTarget = { id: 'v1' }

const dirname = (path: string): string | null => {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? null : path.slice(0, cut)
}

const frames = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()))
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

interface Harness {
  host: HTMLElement
  tree: UseNodeTree<ScopeTarget>
  pane: Ref<RevealPane | null>
  rollup: MarkerRollup<Kind, number>
  markers: ShallowRef<ReadonlyMap<string, Kind>>
  stop: () => void
}

/** A host with a tree, a roll-up, and the marker in `row-meta`. */
async function mount(
  source: NodeSource<ScopeTarget, null> & { compare?: (a: string, b: string) => number },
  initial: ReadonlyMap<string, Kind>,
): Promise<Harness> {
  const host = document.createElement('div')
  document.body.append(host)
  const markers = shallowRef(initial)
  const pane = ref<RevealPane | null>(null)
  let tree!: UseNodeTree<ScopeTarget>
  let rollup!: MarkerRollup<Kind, number>
  const app = createApp(
    defineComponent({
      setup() {
        tree = useNodeTree(source, [item], { transport: null })
        rollup = useMarkerRollup(markers, {
          parentOf: dirname,
          fold: (acc: number | undefined) => (acc ?? 0) + 1,
          compare: source.compare ?? ((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        })
        return () =>
          h(
            NodeTreePane,
            {
              ref: pane,
              rows: tree.rows.value,
              onToggle: (row: TreeRow<ScopeTarget>) => void tree.toggle(row),
              onLoadMore: (row: TreeRow<ScopeTarget>) => void tree.loadMore(row),
            } as never,
            {
              'row-meta': ({ row }: { row: TreeRow<ScopeTarget> }) => {
                const address = row.node!.address
                const own = rollup.markerOf(address)
                if (own) return h(NodeTreeMarker, { tone: TONE[own], label: own })
                const count = rollup.rolledUpOf(address)
                return count ? h(NodeTreeMarker, { tone: 'info', count, label: 'changed' }) : null
              },
            },
          )
      },
    }),
  )
  app.mount(host)
  await settle()
  return {
    host,
    tree,
    pane,
    rollup,
    markers,
    stop: () => {
      app.unmount()
      host.remove()
    },
  }
}

function rowEl(host: HTMLElement, address: string): HTMLElement | undefined {
  return [...host.querySelectorAll<HTMLElement>('[data-node-row]')].find(
    (el) => el.dataset['nodeAddress'] === address,
  )
}

function markerOf(host: HTMLElement, address: string) {
  const el = rowEl(host, address)?.querySelector<HTMLElement>('[data-node-marker]')
  if (!el) return null
  return { tone: el.dataset['nodeMarker'], count: el.dataset['nodeMarkerCount'] ?? null }
}

const focusedAddress = (host: HTMLElement): string | undefined =>
  (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-node-row]')?.dataset[
    'nodeAddress'
  ] ?? (host.contains(document.activeElement) ? '(list)' : undefined)

describe('NodeTreeMarker with useMarkerRollup', () => {
  test('a collapsed folder shows the count of changed files under it', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      'static',
      entriesFromPaths(['a/b/c.md', 'a/b/e.md', 'a/d.md', 'z.md']),
    )
    const h = await mount(
      source,
      new Map<string, Kind>([
        ['a/b/c.md', 'modified'],
        ['a/b/e.md', 'added'],
      ]),
    )
    try {
      expect(rowEl(h.host, 'a')!.dataset['nodeExpanded']).toBe('false')
      expect(markerOf(h.host, 'a')).toEqual({ tone: 'info', count: '2' })
      expect(markerOf(h.host, 'z.md')).toBeNull()
    } finally {
      h.stop()
    }
  })

  test('replacing the map updates every visible row in the same tick', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      'static',
      entriesFromPaths(['a/b/c.md', 'a/d.md', 'e.md']),
    )
    const h = await mount(
      source,
      new Map<string, Kind>([
        ['a/b/c.md', 'modified'],
        ['a/d.md', 'added'],
      ]),
    )
    try {
      await h.tree.expandChain(item, ['a'])
      await settle()
      expect(markerOf(h.host, 'a')).toEqual({ tone: 'info', count: '2' })
      expect(markerOf(h.host, 'a/b')).toEqual({ tone: 'info', count: '1' })
      expect(markerOf(h.host, 'a/d.md')).toEqual({ tone: 'success', count: null })

      h.markers.value = new Map<string, Kind>([['e.md', 'deleted']])
      await nextTick()
      expect(markerOf(h.host, 'a')).toBeNull()
      expect(markerOf(h.host, 'a/b')).toBeNull()
      expect(markerOf(h.host, 'a/d.md')).toBeNull()
      expect(markerOf(h.host, 'e.md')).toEqual({ tone: 'error', count: null })
    } finally {
      h.stop()
    }
  })
})

describe('reveal and stepping', () => {
  test('nextMarked from the last marked address wraps, expands and focuses', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      'static',
      entriesFromPaths(['a/b/c.md', 'a/d.md', 'z.md']),
    )
    const h = await mount(
      source,
      new Map<string, Kind>([
        ['a/b/c.md', 'modified'],
        ['z.md', 'added'],
      ]),
    )
    try {
      expect(rowEl(h.host, 'a/b/c.md')).toBeUndefined()
      const target = { tree: h.tree, pane: h.pane.value, item }
      const to = await nextMarked(target, h.rollup, 'z.md')
      expect(to).toBe('a/b/c.md')
      await frames(4)
      expect(rowEl(h.host, 'a')!.dataset['nodeExpanded']).toBe('true')
      expect(rowEl(h.host, 'a/b')!.dataset['nodeExpanded']).toBe('true')
      expect(focusedAddress(h.host)).toBe('a/b/c.md')

      expect(await previousMarked(target, h.rollup, 'a/b/c.md')).toBe('z.md')
      await frames(4)
      expect(focusedAddress(h.host)).toBe('z.md')
    } finally {
      h.stop()
    }
  })

  test('reveal reaches a target behind a more row', async () => {
    const PAGE = 10
    const children = Array.from({ length: 35 }, (_, i) => `big/${String(i).padStart(2, '0')}.md`)
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'paged',
      async list({ parent, cursor }) {
        if (parent === null) {
          return {
            nodes: [
              { address: 'big', parent: null, label: 'big', kind: 'container', hasChildren: true },
            ],
            truncated: false,
            cursor: null,
          }
        }
        const offset = cursor === null ? 0 : Number(cursor)
        const slice = children.slice(offset, offset + PAGE)
        const next = offset + slice.length
        const truncated = next < children.length
        return {
          nodes: slice.map((address) => ({
            address,
            parent: 'big',
            label: address,
            kind: 'leaf' as const,
            hasChildren: false,
          })),
          truncated,
          cursor: truncated ? String(next) : null,
          total: { value: children.length, exact: true },
        }
      },
    })
    const h = await mount(source, new Map())
    try {
      const found = await reveal({ tree: h.tree, pane: h.pane.value, item }, 'big/31.md', ['big'])
      expect(found).toBe(true)
      await frames(4)
      expect(focusedAddress(h.host)).toBe('big/31.md')
      // Page four holds the target and the last child, so no more row is left.
      expect(h.host.querySelector('[data-node-more]')).toBeNull()
    } finally {
      h.stop()
    }
  })

  test('a newer reveal wins: an older one that finishes later focuses nothing', async () => {
    let openA!: () => void
    const slowA = new Promise<void>((done) => (openA = done))
    const node = (address: string, parent: string | null, kind: 'container' | 'leaf') => ({
      address,
      parent,
      label: address,
      kind,
      hasChildren: kind === 'container',
    })
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'slow-a',
      async list({ parent }) {
        if (parent === 'a') await slowA
        const nodes =
          parent === null
            ? [node('a', null, 'container'), node('z.md', null, 'leaf')]
            : [node('a/x.md', 'a', 'leaf')]
        return { nodes, truncated: false, cursor: null }
      },
    })
    const h = await mount(source, new Map())
    try {
      const target = { tree: h.tree, pane: h.pane.value, item }
      const older = reveal(target, 'a/x.md', ['a'])
      expect(await reveal(target, 'z.md', [])).toBe(true)
      await frames(4)
      expect(focusedAddress(h.host)).toBe('z.md')
      openA()
      expect(await older).toBe(false)
      await frames(4)
      expect(focusedAddress(h.host)).toBe('z.md')
    } finally {
      h.stop()
    }
  })

  test('reveal of an address that does not exist stops and reports false', async () => {
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromPaths(['a/b.md']))
    const h = await mount(source, new Map())
    try {
      expect(await reveal({ tree: h.tree, pane: h.pane.value, item }, 'a/nope.md', ['a'])).toBe(
        false,
      )
    } finally {
      h.stop()
    }
  })
})
