import { describe, expect, test } from 'vitest'
import { createSSRApp, effectScope, nextTick, ref, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import {
  branchKey,
  defineNodeSource,
  useNodeTree,
  type NodePage,
  type TreeNode,
  type TreeRow,
  type UseNodeTree,
} from '../src/useNodeTree.ts'
import { reveal } from '../src/reveal.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

/**
 * The tree model behind the browse column. These tests are the contract the
 * pane relies on, and three of them are the core promises: a triangle drawn from `hasChildren` rather than from an
 * enumeration, a truncated page that cannot render as complete, and addresses
 * that survive being handed back verbatim.
 */

interface MockTransport {
  /** Every `(item, parent, cursor)` triple the tree asked for, in order. */
  calls: string[]
}

/** A store shaped like the real one: opaque addresses, a parent pointer, pages. */
interface Fixture {
  /** `scopeId` → `parent address or ''` → the children of that container. */
  tree: Record<string, Record<string, TreeNode[]>>
  /** Children per page. Anything beyond it is truncated. */
  pageSize?: number
  /** Scope items whose root read throws. */
  failing?: string[]
  /** `item|parent|cursor` → the message to throw. Read per call, so a test
   * can break and heal the same source between reads. */
  fail?: (call: string) => string | undefined
  /** `item|parent|cursor` → a promise the read awaits before answering, so a
   * test can hold one page in flight while something else happens. */
  hold?: (call: string) => Promise<void> | undefined
}

function node(
  address: string,
  parent: string | null,
  kind: 'container' | 'leaf',
  hasChildren = false,
): TreeNode {
  return { address, parent, label: address, kind, hasChildren }
}

function source(fixture: Fixture, transport: MockTransport) {
  const pageSize = fixture.pageSize ?? 100
  return defineNodeSource<ScopeTarget, MockTransport>({
    id: 'test.nodes',
    async list({ item, parent, cursor }) {
      const call = `${item.id}|${parent ?? ''}|${cursor ?? ''}`
      transport.calls.push(call)
      // A scope entry's `subpath` is the item's own root — the same rule the
      // a host binding may follow. Read before the hold, so a held call
      // carries the page that was live when it was issued rather than one the
      // test wrote while it waited.
      const rootKey = item.subpath ?? ''
      const all = fixture.tree[item.id]?.[parent ?? rootKey] ?? []
      const held = fixture.hold?.(call)
      if (held) await held
      if (parent === null && fixture.failing?.includes(item.id)) {
        throw new Error(`${item.id} is unreachable`)
      }
      const failure = fixture.fail?.(call)
      if (failure !== undefined) throw new Error(failure)
      const offset = cursor === null ? 0 : Number(cursor)
      const slice = all.slice(offset, offset + pageSize)
      const consumed = offset + slice.length
      const truncated = consumed < all.length
      return {
        nodes: slice,
        truncated,
        cursor: truncated ? String(consumed) : null,
        total: { value: all.length, exact: true },
      } satisfies NodePage
    },
  })
}

/** Run `body` inside an effect scope, so watchers are torn down after. */
async function withTree(
  fixture: Fixture,
  scope: ScopeTarget[],
  body: (tree: UseNodeTree<ScopeTarget>, transport: MockTransport) => Promise<void>,
): Promise<void> {
  const transport: MockTransport = { calls: [] }
  const running = effectScope()
  try {
    let tree!: UseNodeTree<ScopeTarget>
    running.run(() => {
      tree = useNodeTree(source(fixture, transport), ref(scope), { transport })
    })
    await settle()
    await body(tree, transport)
  } finally {
    running.stop()
  }
}

/** The two direct refetches that re-read a scope item's root. */
const rootRefetches: readonly [string, (tree: UseNodeTree<ScopeTarget>) => Promise<void>][] = [
  ['invalidateItem', (tree) => tree.invalidateItem({ id: 'v1' })],
  ['invalidate(item, null)', (tree) => tree.invalidate({ id: 'v1' }, null)],
]

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await nextTick()
    await Promise.resolve()
  }
}

/** Poll until `test` holds; throw naming `what` if it never does. */
async function waitFor(test: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (test()) return
    await new Promise((done) => setTimeout(done, 5))
  }
  throw new Error(`never arrived: ${what}`)
}

const nodeRows = (rows: readonly TreeRow[]) => rows.filter((row) => row.role === 'node')
const labels = (rows: readonly TreeRow[]) => nodeRows(rows).map((row) => row.label)
const rowFor = (rows: readonly TreeRow[], label: string) =>
  nodeRows(rows).find((row) => row.label === label)!

const ONE: Fixture = {
  tree: {
    v1: {
      '': [
        node('Alpha', null, 'container', true),
        node('Empty', null, 'container', false),
        node('one.md', null, 'leaf'),
      ],
      Alpha: [node('Alpha/a1.md', 'Alpha', 'leaf'), node('Alpha/deep', 'Alpha', 'container', true)],
      'Alpha/deep': [node('Alpha/deep/x.md', 'Alpha/deep', 'leaf')],
    },
  },
}

describe('roots', () => {
  test('the first level is one page per scope item, and nothing deeper is fetched', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Empty', 'one.md'])
      // ONE call. A tree that pre-walked the subtree to know what to draw would
      // have made three.
      expect(transport.calls).toEqual(['v1||'])
    })
  })

  test('an empty scope reads nothing and renders nothing', async () => {
    await withTree(ONE, [], async (tree, transport) => {
      expect(tree.rows.value).toEqual([])
      expect(transport.calls).toEqual([])
    })
  })

  test('a scope item whose root read fails gets an error row; the others still render', async () => {
    const fixture: Fixture = { ...ONE, failing: ['v2'], tree: { ...ONE.tree, v2: { '': [] } } }
    await withTree(fixture, [{ id: 'v1' }, { id: 'v2' }], async (tree) => {
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Empty', 'one.md'])
      const errors = tree.rows.value.filter((row) => row.role === 'error')
      expect(errors).toHaveLength(1)
      expect(errors[0]!.scopeId).toBe('v2')
      expect(errors[0]!.message).toContain('unreachable')
    })
  })

  test('more than one item in scope draws a section per item, in scope order', async () => {
    const fixture: Fixture = {
      tree: { v1: { '': [node('a.md', null, 'leaf')] }, v2: { '': [node('b.md', null, 'leaf')] } },
    }
    await withTree(fixture, [{ id: 'v2' }, { id: 'v1' }], async (tree) => {
      expect(tree.sectioned.value).toBe(true)
      expect(tree.rows.value.map((row) => `${row.role}:${row.scopeId}`)).toEqual([
        'section:v2',
        'node:v2',
        'section:v1',
        'node:v1',
      ])
    })
  })

  test('one item in scope draws no section header', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree) => {
      expect(tree.sectioned.value).toBe(false)
      expect(tree.rows.value.some((row) => row.role === 'section')).toBe(false)
    })
  })

  test("sections: 'always' draws a header even for a single item", async () => {
    const transport: MockTransport = { calls: [] }
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(ONE, transport), ref([{ id: 'v1' }]), {
          transport,
          sections: 'always',
        })
      })
      await settle()
      expect(tree.sectioned.value).toBe(true)
      expect(tree.rows.value[0]!.role).toBe('section')
    } finally {
      running.stop()
    }
  })
})

describe('lazy expansion', () => {
  test('opening a container costs exactly one call, and only for that container', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(labels(tree.rows.value)).toEqual([
        'Alpha',
        'Alpha/a1.md',
        'Alpha/deep',
        'Empty',
        'one.md',
      ])
      expect(transport.calls).toEqual(['v1||', 'v1|Alpha|'])
    })
  })

  test('`hasChildren: false` costs no call at all', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Empty'))
      await settle()
      // Opened, but never fetched: `hasChildren` is what a disclosure triangle
      // is for, and enumerating to discover emptiness is the thing it prevents.
      expect(transport.calls).toEqual(['v1||'])
      expect(rowFor(tree.rows.value, 'Empty').expanded).toBe(true)
    })
  })

  test('re-opening a branch reuses the cached page', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      const open = () => tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await open()
      await settle()
      await open()
      await settle()
      await open()
      await settle()
      expect(transport.calls.filter((call) => call === 'v1|Alpha|')).toHaveLength(1)
      expect(labels(tree.rows.value)).toContain('Alpha/a1.md')
    })
  })

  test('nesting goes as deep as it is opened, and the addresses come back verbatim', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha/deep'))
      await settle()
      const deep = rowFor(tree.rows.value, 'Alpha/deep/x.md')
      expect(deep.depth).toBe(2)
      // The address the tree handed back is the one the store issued — no
      // splitting, joining or re-derivation anywhere in between.
      expect(transport.calls).toEqual(['v1||', 'v1|Alpha|', 'v1|Alpha/deep|'])
      expect(deep.node!.parent).toBe('Alpha/deep')
    })
  })

  test('a leaf never expands', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'one.md'))
      await settle()
      expect(transport.calls).toEqual(['v1||'])
      expect(rowFor(tree.rows.value, 'one.md').expanded).toBeUndefined()
    })
  })

  test('collapseAll closes everything and keeps the pages', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      tree.collapseAll()
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Empty', 'one.md'])
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(transport.calls.filter((call) => call === 'v1|Alpha|')).toHaveLength(1)
    })
  })
})

describe('truncation', () => {
  const many: Fixture = {
    pageSize: 2,
    tree: {
      v1: {
        '': [
          node('a', null, 'leaf'),
          node('b', null, 'leaf'),
          node('c', null, 'leaf'),
          node('d', null, 'leaf'),
          node('e', null, 'leaf'),
        ],
      },
    },
  }

  test('a truncated page renders a `more` row carrying what it knows', async () => {
    await withTree(many, [{ id: 'v1' }], async (tree) => {
      const more = tree.rows.value.filter((row) => row.role === 'more')
      expect(more).toHaveLength(1)
      expect(more[0]!.shown).toBe(2)
      expect(more[0]!.total).toEqual({ value: 5, exact: true })
      expect(labels(tree.rows.value)).toEqual(['a', 'b'])
    })
  })

  test('loading more appends and keeps the row until the last page', async () => {
    await withTree(many, [{ id: 'v1' }], async (tree, transport) => {
      const more = () => tree.rows.value.find((row) => row.role === 'more')
      await tree.loadMore(more()!)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['a', 'b', 'c', 'd'])
      expect(more()!.shown).toBe(4)

      await tree.loadMore(more()!)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['a', 'b', 'c', 'd', 'e'])
      // Nothing left: the affordance is gone, which is the only way a complete
      // list is distinguishable from a truncated one.
      expect(more()).toBeUndefined()
      expect(transport.calls).toEqual(['v1||', 'v1||2', 'v1||4'])
    })
  })

  test('a truncated NESTED branch gets its own `more` row at its own depth', async () => {
    const nested: Fixture = {
      pageSize: 2,
      tree: {
        v1: {
          '': [node('Big', null, 'container', true)],
          Big: [
            node('Big/1', 'Big', 'leaf'),
            node('Big/2', 'Big', 'leaf'),
            node('Big/3', 'Big', 'leaf'),
          ],
        },
      },
    }
    await withTree(nested, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Big'))
      await settle()
      const more = tree.rows.value.find((row) => row.role === 'more')!
      expect(more.depth).toBe(1)
      expect(more.parent).toBe('Big')
      expect(more.shown).toBe(2)

      await tree.loadMore(more)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Big', 'Big/1', 'Big/2', 'Big/3'])
      expect(transport.calls).toEqual(['v1||', 'v1|Big|', 'v1|Big|2'])
    })
  })

  test('an inexact total survives as inexact', async () => {
    const estimating = defineNodeSource<ScopeTarget, MockTransport>({
      id: 'test.estimating',
      async list() {
        return {
          nodes: [node('a', null, 'leaf')],
          truncated: true,
          cursor: '1',
          total: { value: 900, exact: false },
        }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(estimating, ref([{ id: 'v1' }]), { transport: { calls: [] } })
      })
      await settle()
      const more = tree.rows.value.find((row) => row.role === 'more')!
      expect(more.total).toEqual({ value: 900, exact: false })
    } finally {
      running.stop()
    }
  })
})

describe('refresh', () => {
  test('refresh keeps expansion and refetches every open branch', async () => {
    // Guards the open-branch refetch in `refresh` (src/useNodeTree.ts): without
    // it an open branch renders blank.
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(labels(tree.rows.value)).toContain('Alpha/a1.md')

      transport.calls.length = 0
      await tree.refresh()
      await settle()
      expect(labels(tree.rows.value)).toEqual([
        'Alpha',
        'Alpha/a1.md',
        'Alpha/deep',
        'Empty',
        'one.md',
      ])
      expect(rowFor(tree.rows.value, 'Alpha').expanded).toBe(true)
      // Exactly two reads: the root page and the one open branch.
      expect(transport.calls.sort()).toEqual(['v1|Alpha|', 'v1||'])
    })
  })
})

describe('scope changes', () => {
  test('a scope change drops every cached branch rather than showing another item’s', async () => {
    const two: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
        v2: { '': [node('Beta', null, 'leaf')] },
      },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(two, transport), scope, { transport })
      })
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x'])

      scope.value = [{ id: 'v2' }]
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Beta'])
      // Back again: the expansion is not remembered, because an address only
      // means anything inside the item it came from.
      scope.value = [{ id: 'v1' }]
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha'])
    } finally {
      running.stop()
    }
  })

  test('adding a scope item keeps the other items’ branches and expansion', async () => {
    const two: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
        v2: { '': [node('Beta', null, 'leaf')] },
      },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(two, transport), scope, { transport })
      })
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()

      scope.value = [{ id: 'v1' }, { id: 'v2' }]
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x', 'Beta'])
      expect(rowFor(tree.rows.value, 'Alpha').expanded).toBe(true)
    } finally {
      running.stop()
    }
  })

  test('a subpath change under the same id drops that item’s cache', async () => {
    // A pin moves the item's root: its old addresses are rooted elsewhere now,
    // and retaining them would render the unpinned tree under the pinned root.
    const pinnable: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/a1.md', 'Alpha', 'leaf')],
        },
      },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(pinnable, transport), scope, { transport })
      })
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()

      scope.value = [{ id: 'v1', subpath: 'Alpha' }]
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha/a1.md'])
      expect(tree.rows.value.some((row) => row.label === 'Alpha')).toBe(false)
    } finally {
      running.stop()
    }
  })

  test('a scope entry with a subpath roots the tree at that subpath', async () => {
    const pinned: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/a1.md', 'Alpha', 'leaf')],
        },
      },
    }
    await withTree(pinned, [{ id: 'v1', subpath: 'Alpha' }], async (tree, transport) => {
      // The pin IS the root: no client-side filtering of a wider read.
      expect(labels(tree.rows.value)).toEqual(['Alpha/a1.md'])
      expect(transport.calls).toEqual(['v1||'])
    })
  })
})

describe('expandChain', () => {
  test('reveals a deep path in parallel without consulting hasChildren', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      transport.calls.length = 0
      await tree.expandChain({ id: 'v1' }, ['Alpha', 'Alpha/deep'])
      await settle()
      expect(labels(tree.rows.value)).toEqual([
        'Alpha',
        'Alpha/a1.md',
        'Alpha/deep',
        'Alpha/deep/x.md',
        'Empty',
        'one.md',
      ])
      // Two branch reads, and unordered — the chain fetches in parallel.
      expect(transport.calls.sort()).toEqual(['v1|Alpha/deep|', 'v1|Alpha|'])

      // Revealing again costs nothing: both branches are loaded.
      transport.calls.length = 0
      await tree.expandChain({ id: 'v1' }, ['Alpha', 'Alpha/deep'])
      expect(transport.calls).toEqual([])
    })
  })

  test('resolves to the folders it opened, which collapse closes again', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree) => {
      expect(await tree.expandChain({ id: 'v1' }, ['Alpha'])).toEqual(['Alpha'])
      // `Alpha` was already open: only `Alpha/deep` is new.
      const opened = await tree.expandChain({ id: 'v1' }, ['Alpha', 'Alpha/deep'])
      expect(opened).toEqual(['Alpha/deep'])
      tree.collapse({ id: 'v1' }, opened)
      await settle()
      expect(labels(tree.rows.value)).toEqual([
        'Alpha',
        'Alpha/a1.md',
        'Alpha/deep',
        'Empty',
        'one.md',
      ])
    })
  })

  test('waits for a chain branch whose read is already in flight', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (call === 'v1|Alpha|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await waitFor(() => rowFor(tree.rows.value, 'Alpha').loading === true, 'Alpha loading')

      let resolved = false
      const chain = tree.expandChain({ id: 'v1' }, ['Alpha']).then(() => {
        resolved = true
      })
      await settle()
      // The toggle's read is still held, so the chain is not loaded yet.
      expect(resolved).toBe(false)

      gate.resolve()
      await chain
      expect(labels(tree.rows.value)).toContain('Alpha/a1.md')
    })
  })

  test('reveal finds a node whose branch was already loading', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (call === 'v1|Alpha|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await waitFor(() => rowFor(tree.rows.value, 'Alpha').loading === true, 'Alpha loading')

      const found = reveal({ tree, item: { id: 'v1' } }, 'Alpha/a1.md', ['Alpha'])
      await settle()
      gate.resolve()
      expect(await found).toBe(true)
    })
  })
})

describe('invalidation', () => {
  test('a created child in a previously-empty folder appears via two-level invalidation', async () => {
    // The stale-hasChildren trap: `Empty` was fetched with hasChildren:false,
    // so no toggle will ever read it. Invalidating the ROOT branch (the
    // parent's page) refreshes the row; invalidating `Empty`, which is open,
    // reads the new child.
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Empty', null, 'container', false)],
          Empty: [],
        },
      },
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Empty'))
      await settle()
      // hasChildren:false → expanded with zero calls, zero children.
      expect(transport.calls).toEqual(['v1||'])

      // A note lands in it on disk.
      fixture.tree['v1']!['']!.splice(0, 1, node('Empty', null, 'container', true))
      fixture.tree['v1']!['Empty'] = [node('Empty/new.md', 'Empty', 'leaf')]

      // Invalidating the changed path's parent AND grandparent is enough here.
      await tree.invalidate({ id: 'v1' }, 'Empty')
      await tree.invalidate({ id: 'v1' }, null)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Empty', 'Empty/new.md'])
      expect(rowFor(tree.rows.value, 'Empty').node?.hasChildren).toBe(true)
    })
  })

  test('invalidating a collapsed branch drops the cache without a fetch', async () => {
    await withTree(ONE, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      transport.calls.length = 0

      await tree.invalidate({ id: 'v1' }, 'Alpha')
      expect(transport.calls).toEqual([])
      // …and the next open re-reads instead of serving the dropped page.
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(transport.calls).toEqual(['v1|Alpha|'])
    })
  })

  test('invalidateItem refetches the root and every open branch of that item only', async () => {
    const two: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
        v2: { '': [node('Beta', null, 'leaf')] },
      },
    }
    await withTree(two, [{ id: 'v1' }, { id: 'v2' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      transport.calls.length = 0

      await tree.invalidateItem({ id: 'v1' })
      await settle()
      expect(transport.calls.sort()).toEqual(['v1|Alpha|', 'v1||'])
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x', 'Beta'])
    })
  })
})

describe('branchKey', () => {
  test('a scope id and an address cannot run together into one key', () => {
    // Without the `\u0000` separator, `('ab', null)` and `('a', 'b')` would
    // both key as `ab`. The separator is written as an escape: a literal
    // control byte makes git treat the file as binary and hide it from review.
    expect(branchKey('ab', null)).not.toBe(branchKey('a', 'b'))
    expect(branchKey('v', 'Alpha')).toBe('v\u0000Alpha')
  })

  test('the item’s root and a node at the address `` are two branches', async () => {
    expect(branchKey('v', null)).not.toBe(branchKey('v', ''))

    // `/etc` split on `/` puts `etc` under the address ''.
    const transport: MockTransport = { calls: [] }
    const absolute = defineNodeSource<ScopeTarget, MockTransport>({
      id: 'absolute',
      async list({ parent }) {
        const nodes =
          parent === null
            ? [node('', null, 'container', true)]
            : [node('/etc', '', 'leaf'), node('/usr', '', 'leaf')]
        return { nodes, truncated: false, cursor: null }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(absolute, ref([{ id: 'v1' }]), { transport })
      })
      await settle()
      await tree.toggle(rowFor(tree.rows.value, ''))
      expect(nodeRows(tree.rows.value).map((row) => [row.node!.address, row.depth])).toEqual([
        ['', 0],
        ['/etc', 1],
        ['/usr', 1],
      ])
    } finally {
      running.stop()
    }
  })
})

describe('failure recovery', () => {
  test('a failed loadMore keeps the pages that landed and the row that retries', async () => {
    let broken = true
    const fixture: Fixture = {
      pageSize: 2,
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [
            node('Alpha/1', 'Alpha', 'leaf'),
            node('Alpha/2', 'Alpha', 'leaf'),
            node('Alpha/3', 'Alpha', 'leaf'),
            node('Alpha/4', 'Alpha', 'leaf'),
          ],
        },
      },
      fail: (call) => (broken && call === 'v1|Alpha|2' ? 'page 2 blew up' : undefined),
    }
    const more = (tree: UseNodeTree<ScopeTarget>) =>
      tree.rows.value.find((row) => row.role === 'more')
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/1', 'Alpha/2'])

      await tree.loadMore(more(tree)!)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/1', 'Alpha/2'])
      expect(
        tree.rows.value.filter((row) => row.role === 'error').map((row) => row.message),
      ).toEqual(['page 2 blew up'])
      expect(more(tree)).toBeDefined()

      broken = false
      await tree.loadMore(more(tree)!)
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/1', 'Alpha/2', 'Alpha/3', 'Alpha/4'])
      expect(tree.rows.value.some((row) => row.role === 'error')).toBe(false)
    })
  })

  test('a root refetch that fails renders its error rather than claiming empty', async () => {
    let broken = false
    const fixture: Fixture = {
      tree: { v1: { '': [node('Alpha', null, 'leaf')] } },
      fail: (call) => (broken && call === 'v1||' ? 'root read blew up' : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      expect(labels(tree.rows.value)).toEqual(['Alpha'])
      broken = true
      await tree.invalidate({ id: 'v1' }, null)
      await settle()
      // The last page that landed stays, with the failure under it.
      expect(tree.rows.value.map((row) => `${row.role}:${row.message ?? row.label}`)).toEqual([
        'node:Alpha',
        'error:root read blew up',
      ])
    })
  })

  const staleRereads: readonly [string, (tree: UseNodeTree<ScopeTarget>) => Promise<unknown>][] = [
    [
      'invalidate',
      (tree) =>
        Promise.all([tree.invalidate({ id: 'v1' }, 'Alpha'), tree.invalidate({ id: 'v1' }, null)]),
    ],
    ['invalidateItem', (tree) => tree.invalidateItem({ id: 'v1' })],
  ]
  for (const [name, reread] of staleRereads) {
    test(`${name} keeps a visible branch's rows on screen until the re-read lands`, async () => {
      const gate = deferred()
      let held = false
      const fixture: Fixture = {
        tree: {
          v1: {
            '': [node('Alpha', null, 'container', true)],
            Alpha: [node('Alpha/old', 'Alpha', 'leaf')],
          },
        },
        hold: () => (held ? gate.promise : undefined),
      }
      await withTree(fixture, [{ id: 'v1' }], async (tree) => {
        await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
        await settle()
        expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/old'])

        fixture.tree.v1!['Alpha'] = [node('Alpha/new', 'Alpha', 'leaf')]
        held = true
        const done = reread(tree)
        await settle()
        // The re-reads are on the wire: nothing blanked, and no row spins.
        expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/old'])
        expect(rowFor(tree.rows.value, 'Alpha').loading).toBeUndefined()

        gate.resolve()
        await done
        await settle()
        expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/new'])
      })
    })
  }

  for (const [name, refetch] of rootRefetches) {
    test(`${name} clears a root failure once the source recovers`, async () => {
      const fixture: Fixture = { tree: { v1: { '': [node('A', null, 'leaf')] } }, failing: ['v1'] }
      await withTree(fixture, [{ id: 'v1' }], async (tree) => {
        expect(tree.rows.value.map((row) => row.role)).toEqual(['error'])
        fixture.failing = []
        await refetch(tree)
        await settle()
        expect(labels(tree.rows.value)).toEqual(['A'])
        expect(tree.rows.value.some((row) => row.role === 'error')).toBe(false)
      })
    })
  }

  test('a failed root that is being retried is not reported as empty', async () => {
    const gate = deferred()
    let broken = true
    const fixture: Fixture = {
      tree: { v1: { '': [node('A', null, 'leaf')] } },
      fail: () => (broken ? 'down' : undefined),
      hold: () => (broken ? undefined : gate.promise),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      expect(shape(tree.rows.value)).toEqual(['error:down'])
      broken = false
      const retry = tree.invalidate({ id: 'v1' }, null)
      await settle()
      expect(shape(tree.rows.value)).toEqual([])
      gate.resolve()
      await retry
      expect(labels(tree.rows.value)).toEqual(['A'])
    })
  })

  test('re-opening a branch whose only read failed retries it', async () => {
    let broken = true
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
      },
      fail: (call) => (broken && call === 'v1|Alpha|' ? 'transient network blip' : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree, transport) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(tree.rows.value.some((row) => row.role === 'error')).toBe(true)

      broken = false
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x'])
      expect(transport.calls).toEqual(['v1||', 'v1|Alpha|', 'v1|Alpha|'])
    })
  })

  test('retrying a branch whose read failed shows its spinner and no empty row', async () => {
    const gate = deferred()
    let broken = true
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
      },
      fail: (call) => (broken && call === 'v1|Alpha|' ? 'transient network blip' : undefined),
      hold: (call) => (!broken && call === 'v1|Alpha|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      expect(tree.rows.value.some((row) => row.role === 'error')).toBe(true)

      broken = false
      await tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()
      // The retry is on the wire: a load, with the spinner and no empty row.
      expect(rowFor(tree.rows.value, 'Alpha').loading).toBe(true)
      expect(tree.rows.value.some((row) => row.role === 'empty')).toBe(false)

      gate.resolve()
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x'])
    })
  })
})

describe('in-flight reads', () => {
  test('a scope change does not abort an in-flight fetch of a surviving item', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
        v2: { '': [node('Beta', null, 'leaf')] },
      },
      hold: (call) => (call === 'v1|Alpha|' ? gate.promise : undefined),
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(fixture, transport), scope, { transport })
      })
      await settle()
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()

      // v1 is unchanged by the addition, so its open folder's read must land.
      scope.value = [{ id: 'v1' }, { id: 'v2' }]
      await settle()
      gate.resolve()
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x', 'Beta'])
    } finally {
      running.stop()
    }
  })

  test('an aborted fetch does not settle a newer fetch’s loading flag', async () => {
    const gates = [deferred(), deferred()]
    let seen = 0
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
      },
      hold: (call) => (call === 'v1|Alpha|' ? gates[seen++]!.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()

      // refresh aborts fetch #1 and issues fetch #2 for the same branch.
      const done = tree.refresh()
      await settle()
      gates[0]!.resolve()
      await settle()
      // Fetch #2 is still in flight.
      expect(rowFor(tree.rows.value, 'Alpha').loading).toBe(true)

      gates[1]!.resolve()
      await done
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x'])
    })
  })

  test('a refresh in flight never claims the tree is empty', async () => {
    const gate = deferred()
    let held = false
    const fixture: Fixture = {
      tree: { v1: { '': [node('A', null, 'leaf')] } },
      hold: (call) => (held && call === 'v1||' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      expect(labels(tree.rows.value)).toEqual(['A'])
      held = true
      const done = tree.refresh()
      await settle()
      // The caches are gone but the read has not landed — "nothing here" would
      // be a lie about data that exists.
      expect(tree.rows.value.some((row) => row.role === 'empty')).toBe(false)
      expect(tree.settled.value).toBe(false)

      gate.resolve()
      await done
      await settle()
      expect(labels(tree.rows.value)).toEqual(['A'])
      expect(tree.settled.value).toBe(true)
    })
  })
})

describe('scope deltas', () => {
  test('a subpath move drops that item’s expansion and its nested branches', async () => {
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [
            node('Alpha/a1.md', 'Alpha', 'leaf'),
            node('Alpha/deep', 'Alpha', 'container', true),
          ],
          'Alpha/deep': [node('Alpha/deep/x.md', 'Alpha/deep', 'leaf')],
        },
      },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(fixture, transport), scope, { transport })
      })
      await settle()
      await tree.expandChain({ id: 'v1' }, ['Alpha', 'Alpha/deep'])
      await settle()

      // The pin re-roots the item — see `knownItems` in src/useNodeTree.ts.
      scope.value = [{ id: 'v1', subpath: 'Alpha' }]
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha/a1.md', 'Alpha/deep'])
      expect(rowFor(tree.rows.value, 'Alpha/deep').expanded).toBe(false)
    } finally {
      running.stop()
    }
  })
})

describe('direct refetches', () => {
  for (const [name, refetch] of rootRefetches) {
    test(`an ${name} in flight never claims the tree is empty`, async () => {
      const gate = deferred()
      let held = false
      const fixture: Fixture = {
        tree: { v1: { '': [node('A', null, 'leaf')] } },
        hold: (call) => (held && call === 'v1||' ? gate.promise : undefined),
      }
      await withTree(fixture, [{ id: 'v1' }], async (tree) => {
        expect(labels(tree.rows.value)).toEqual(['A'])
        held = true
        const done = refetch(tree)
        await settle()
        // The re-read has not landed; an empty row here would be the same lie
        // `refresh` is not allowed to tell.
        expect(tree.rows.value.some((row) => row.role === 'empty')).toBe(false)

        gate.resolve()
        await done
        await settle()
        expect(labels(tree.rows.value)).toEqual(['A'])
      })
    })
  }

  test('a completed fan-out run leaves an in-flight direct fetch owning its branch', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      pageSize: 1,
      tree: {
        v1: { '': [node('A', null, 'leaf'), node('B', null, 'leaf')] },
        v2: { '': [node('C', null, 'leaf')] },
      },
      hold: (call) => (call === 'v1||1' ? gate.promise : undefined),
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(fixture, transport), scope, { transport })
      })
      await settle()
      const more = () => tree.rows.value.find((row) => row.role === 'more')!
      void tree.loadMore(more())
      await settle()

      // The added item makes the seam re-read every root, v1's included. That
      // run must not clear the `loading` flag the page-2 fetch is holding.
      scope.value = [{ id: 'v1' }, { id: 'v2' }]
      await settle()
      void tree.loadMore(more())
      await settle()
      expect(transport.calls.filter((call) => call === 'v1||1')).toHaveLength(1)

      gate.resolve()
      await settle()
      expect(labels(tree.rows.value)).toEqual(['A', 'B', 'C'])
    } finally {
      running.stop()
    }
  })

  test('a failed root re-read keeps the last good page beside its error row', async () => {
    const fixture: Fixture = {
      tree: { v1: { '': [node('A', null, 'leaf')] }, v2: { '': [node('B', null, 'leaf')] } },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(fixture, transport), scope, { transport })
      })
      await settle()
      expect(labels(tree.rows.value)).toEqual(['A'])

      fixture.failing = ['v1']
      scope.value = [{ id: 'v1' }, { id: 'v2' }]
      await settle()
      // A re-read that failed says nothing about the page that did land, so the
      // error joins it rather than erasing it.
      expect(tree.rows.value.map((row) => `${row.role}:${row.label}`)).toEqual([
        'section:v1',
        'node:A',
        'error:v1 is unreachable',
        'section:v2',
        'node:B',
      ])
    } finally {
      running.stop()
    }
  })

  test('a fetch invalidated mid-flight discards its page instead of clobbering the retry', async () => {
    const gate = deferred()
    let seen = 0
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/stale', 'Alpha', 'leaf')],
        },
      },
      // Only the first read of the branch is held; the second answers at once.
      hold: (call) => (call === 'v1|Alpha|' && seen++ === 0 ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      await settle()

      // The branch changes while the first read is still out, so it is
      // invalidated and re-read.
      fixture.tree.v1!['Alpha'] = [node('Alpha/fresh', 'Alpha', 'leaf')]
      await tree.invalidate({ id: 'v1' }, 'Alpha')
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/fresh'])

      // The held read now lands with the page the invalidation just replaced.
      gate.resolve()
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/fresh'])
    })
  })

  test('a fan-out run that started before an invalidate does not overwrite its refetch', async () => {
    const gate = deferred()
    let seen = 0
    const fixture: Fixture = {
      tree: { v1: { '': [node('old', null, 'leaf')] } },
      // Only the fan-out's read is held; the direct refetch answers at once.
      hold: (call) => (call === 'v1||' && seen++ === 0 ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      expect(tree.pending.value).toBe(true)

      fixture.tree.v1![''] = [node('new', null, 'leaf')]
      await tree.invalidate({ id: 'v1' }, null)
      expect(labels(tree.rows.value)).toEqual(['new'])

      // The fan-out lands with the page the invalidation replaced.
      gate.resolve()
      await waitFor(() => !tree.pending.value, 'the fan-out run to land')
      await settle()
      expect(labels(tree.rows.value)).toEqual(['new'])
    })
  })

  test('a fan-out run that started before invalidateItem does not overwrite its refetch', async () => {
    const gate = deferred()
    let seen = 0
    const fixture: Fixture = {
      tree: { v1: { '': [node('old', null, 'leaf')] } },
      hold: (call) => (call === 'v1||' && seen++ === 0 ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      // The first fan-out run is still held, so no root page is cached yet.
      fixture.tree.v1![''] = [node('new', null, 'leaf')]
      await tree.invalidateItem({ id: 'v1' })
      expect(labels(tree.rows.value)).toEqual(['new'])

      gate.resolve()
      await waitFor(() => !tree.pending.value, 'the fan-out run to land')
      await settle()
      expect(labels(tree.rows.value)).toEqual(['new'])
    })
  })

  test('a fan-out run in flight over a cached root does not overwrite an invalidateItem refetch', async () => {
    const gate = deferred()
    let seen = 0
    const fixture: Fixture = {
      tree: { v1: { '': [node('old', null, 'leaf')] } },
      // The initial read answers at once; only the refresh's fan-out is held.
      hold: (call) => (call === 'v1||' && seen++ === 1 ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await waitFor(() => !tree.pending.value, 'the first read to land')
      expect(labels(tree.rows.value)).toEqual(['old'])

      const done = tree.refresh()
      await settle()
      fixture.tree.v1![''] = [node('new', null, 'leaf')]
      await tree.invalidateItem({ id: 'v1' })
      expect(labels(tree.rows.value)).toEqual(['new'])

      // The fan-out lands with the page the invalidation replaced.
      gate.resolve()
      await done
      await settle()
      expect(labels(tree.rows.value)).toEqual(['new'])
    })
  })

  test('expandChain retries a branch whose only read failed', async () => {
    let broken = true
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('Alpha', null, 'container', true)],
          Alpha: [node('Alpha/x', 'Alpha', 'leaf')],
        },
      },
      fail: (call) => (broken && call === 'v1|Alpha|' ? 'transient network blip' : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await tree.expandChain({ id: 'v1' }, ['Alpha'])
      await settle()
      expect(tree.rows.value.some((row) => row.role === 'error')).toBe(true)

      broken = false
      await tree.expandChain({ id: 'v1' }, ['Alpha'])
      await settle()
      expect(labels(tree.rows.value)).toEqual(['Alpha', 'Alpha/x'])
      expect(tree.rows.value.some((row) => row.role === 'error')).toBe(false)
    })
  })
})

const shape = (rows: readonly TreeRow[]) => rows.map((row) => `${row.role}:${row.label}`)

describe('races between reads', () => {
  test('a late scoped root read does not overwrite a newer invalidate of the same root', async () => {
    const gate = deferred()
    let armed = false
    const fixture: Fixture = {
      tree: { v1: { '': [node('file-v1', null, 'leaf')] } },
      // Hold only the next root read once armed: the scoped one `refresh` issues.
      hold: (call) => {
        if (!armed || call !== 'v1||') return undefined
        armed = false
        return gate.promise
      },
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      armed = true
      void tree.refresh()
      // The source changes while that read is out, and the host re-reads the root.
      fixture.tree.v1![''] = [node('file-v2', null, 'leaf')]
      await tree.invalidate({ id: 'v1' }, null)
      expect(labels(tree.rows.value)).toEqual(['file-v2'])

      gate.resolve()
      await waitFor(() => tree.settled.value, 'the refresh to settle')
      await settle()
      expect(labels(tree.rows.value)).toEqual(['file-v2'])
    })
  })

  test('a late scoped root read does not overwrite a newer invalidateItem after a refresh cleared the cache', async () => {
    const gate = deferred()
    let armed = false
    const fixture: Fixture = {
      tree: { v1: { '': [node('file-v1', null, 'leaf')] } },
      hold: (call) => {
        if (!armed || call !== 'v1||') return undefined
        armed = false
        return gate.promise
      },
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      armed = true
      // `refresh` empties the cache, so the item has no root entry while its
      // scoped read is out.
      void tree.refresh()
      fixture.tree.v1![''] = [node('file-v2', null, 'leaf')]
      await tree.invalidateItem({ id: 'v1' })
      expect(labels(tree.rows.value)).toEqual(['file-v2'])

      gate.resolve()
      await waitFor(() => tree.settled.value, 'the refresh to settle')
      await settle()
      expect(labels(tree.rows.value)).toEqual(['file-v2'])
    })
  })

  test('a root read that lands just before the next run starts still yields to a newer invalidate', async () => {
    const first = deferred()
    const second = deferred()
    let rootReads = 0
    const fixture: Fixture = {
      tree: { v1: { '': [node('file-v1', null, 'leaf')] } },
      // Root read 1 is the initial one; 2 is the scoped run `refresh` issues,
      // 3 the invalidate, 4 the run the second `refresh` below starts.
      hold: (call) => {
        if (call !== 'v1||') return undefined
        rootReads += 1
        if (rootReads === 2) return first.promise
        if (rootReads === 4) return second.promise
        return undefined
      },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(fixture, transport), scope, { transport })
        // The next run starts in the same tick the first one lands, before
        // the tree's own watcher has written that run's page.
        watch(
          () => tree.pending.value,
          (pending) => {
            if (!pending && rootReads === 3) void tree.refresh()
          },
          { flush: 'sync' },
        )
      })
      await waitFor(() => labels(tree.rows.value).includes('file-v1'), 'the initial root page')

      void tree.refresh()
      fixture.tree.v1![''] = [node('file-v2', null, 'leaf')]
      await tree.invalidate({ id: 'v1' }, null)
      expect(labels(tree.rows.value)).toEqual(['file-v2'])

      first.resolve()
      await waitFor(() => rootReads === 4, 'the second run to start')
      await settle()
      // Run 1 read the root before the invalidate did: its page is older than
      // the one it would land on, so it lands nowhere.
      expect(labels(tree.rows.value)).not.toContain('file-v1')
      second.resolve()
      await waitFor(() => labels(tree.rows.value).includes('file-v2'), 'the second run to land')
    } finally {
      running.stop()
    }
  })

  test('expandChain waits for a chain branch whose fetch is already in flight', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('a', null, 'container', true)],
          a: [node('a/x', 'a', 'leaf')],
        },
      },
      hold: (call) => (call === 'v1|a|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'a'))
      const chain = tree.expandChain({ id: 'v1' }, ['a']).then(() => labels(tree.rows.value))
      setTimeout(gate.resolve, 20)
      expect(await chain).toEqual(['a', 'a/x'])
    })
  })
})

describe('a branch whose fetch is already in flight', () => {
  test('toggle reopening it resolves at once rather than waiting on that fetch', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('a', null, 'container', true)],
          a: [node('a/x', 'a', 'leaf')],
        },
      },
      hold: (call) => (call === 'v1|a|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'a'))
      await tree.toggle(rowFor(tree.rows.value, 'a'))
      let reopened = false
      void tree.toggle(rowFor(tree.rows.value, 'a')).then(() => (reopened = true))
      await waitFor(() => reopened, 'the reopen to resolve')
      expect(rowFor(tree.rows.value, 'a').loading).toBe(true)
      gate.resolve()
      await waitFor(() => labels(tree.rows.value).includes('a/x'), 'the page to land')
    })
  })
})

describe('the empty row of an open child branch', () => {
  test('a retry in flight is not reported as empty', async () => {
    const gate = deferred()
    let reads = 0
    const fixture: Fixture = {
      tree: {
        v1: {
          '': [node('F', null, 'container', true), node('G', null, 'leaf')],
          F: [node('F/x', 'F', 'leaf')],
        },
      },
      fail: (call) => (call === 'v1|F|' && reads === 1 ? 'boom' : undefined),
      hold: (call) => {
        if (call !== 'v1|F|') return undefined
        reads += 1
        return reads === 2 ? gate.promise : undefined
      },
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await tree.toggle(rowFor(tree.rows.value, 'F'))
      expect(shape(tree.rows.value)).toEqual(['node:F', 'error:boom', 'node:G'])

      // Close and reopen to retry; the retry is held in flight.
      await tree.toggle(rowFor(tree.rows.value, 'F'))
      const retry = tree.toggle(rowFor(tree.rows.value, 'F'))
      await waitFor(() => rowFor(tree.rows.value, 'F').loading === true, 'the retry to start')
      expect(shape(tree.rows.value)).toEqual(['node:F', 'node:G'])

      gate.resolve()
      await retry
      expect(shape(tree.rows.value)).toEqual(['node:F', 'node:F/x', 'node:G'])
    })
  })

  test('a truncated first page with no nodes is not reported as empty', async () => {
    const transport: MockTransport = { calls: [] }
    const truncatedEmpty = defineNodeSource<ScopeTarget, MockTransport>({
      id: 'truncated-empty',
      async list({ parent }) {
        if (parent === null) {
          return { nodes: [node('G', null, 'container', true)], truncated: false, cursor: null }
        }
        return { nodes: [], truncated: true, cursor: 'c1' }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(truncatedEmpty, ref([{ id: 'v1' }]), { transport })
      })
      await waitFor(() => labels(tree.rows.value).includes('G'), 'the root page')
      await tree.toggle(rowFor(tree.rows.value, 'G'))
      expect(shape(tree.rows.value)).toEqual(['node:G', 'more:Load more'])
    } finally {
      running.stop()
    }
  })
})

describe('a re-read in flight', () => {
  for (const [name, target, chain] of [
    ['an ancestor', 'Alpha', ['Alpha']],
    ['the root', null, []],
  ] as const) {
    test(`reveal finds a node that a re-read of ${name} is bringing`, async () => {
      const gates = [deferred(), deferred()]
      let held = 0
      const fixture: Fixture = {
        tree: { v1: { '': [node('Alpha', null, 'container', true)], Alpha: [] } },
        hold: (call) =>
          held > 0 && call === `v1|${target ?? ''}|` ? gates[held++ - 1]?.promise : undefined,
      }
      await withTree(fixture, [{ id: 'v1' }], async (tree) => {
        await tree.expandChain({ id: 'v1' }, ['Alpha'])
        held = 1
        // The host creates a node, invalidates the folder and reveals the node.
        void tree.invalidate({ id: 'v1' }, target)
        fixture.tree['v1']![target ?? ''] = [
          node('Alpha', null, 'container', true),
          node('new.md', target, 'leaf'),
        ].slice(target === null ? 0 : 1)
        const found = reveal({ tree, item: { id: 'v1' } }, 'new.md', chain)
        await settle()
        // A second change supersedes the first re-read; only the newer one has the node.
        void tree.invalidate({ id: 'v1' }, target)
        gates[0]!.resolve()
        await settle()
        gates[1]!.resolve()
        expect(await found).toBe(true)
      })
    })
  }

  for (const [name, target] of [
    ['an open folder', 'Alpha'],
    ['the root', null],
  ] as const) {
    test(`the empty row of ${name} stays on screen until it lands`, async () => {
      const gate = deferred()
      let held = false
      const fixture: Fixture = {
        tree: {
          v1: { '': target === null ? [] : [node('Alpha', null, 'container', true)], Alpha: [] },
        },
        hold: () => (held ? gate.promise : undefined),
      }
      await withTree(fixture, [{ id: 'v1' }], async (tree) => {
        if (target !== null) await tree.expandChain({ id: 'v1' }, [target])
        const before = shape(tree.rows.value)
        expect(before.at(-1)).toBe('empty:Nothing here')
        held = true
        const done = tree.invalidate({ id: 'v1' }, target)
        await settle()
        expect(shape(tree.rows.value)).toEqual(before)
        gate.resolve()
        await done
        expect(shape(tree.rows.value)).toEqual(before)
      })
    })
  }
})

describe('reveal beside a read that never lands', () => {
  const never = new Promise<void>(() => {})

  test('does not wait for a re-read when the row is already shown', async () => {
    let held = false
    const fixture: Fixture = { ...ONE, hold: () => (held ? never : undefined) }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      await tree.expandChain({ id: 'v1' }, ['Alpha'])
      held = true
      void tree.invalidateItem({ id: 'v1' })
      expect(await reveal({ tree, item: { id: 'v1' } }, 'Alpha/a1.md', ['Alpha'])).toBe(true)
    })
  })

  test('goes on as soon as the row shows, whatever else is being read', async () => {
    let held = false
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (held && call === 'v1||' ? never : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      held = true
      void tree.invalidate({ id: 'v1' }, null)
      expect(await reveal({ tree, item: { id: 'v1' } }, 'Alpha/a1.md', ['Alpha'])).toBe(true)
    })
  })

  test('follows a re-read that takes over from the first root read', async () => {
    const gates = [deferred(), deferred()]
    let reads = 0
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (call === 'v1||' ? gates[reads++]?.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      const found = reveal({ tree, item: { id: 'v1' } }, 'Alpha/a1.md', ['Alpha'])
      await settle()
      // A change event arrives before the first page does.
      void tree.invalidate({ id: 'v1' }, null)
      gates[0]!.resolve()
      await settle()
      gates[1]!.resolve()
      expect(await found).toBe(true)
    })
  })

  test('expandChain resolves after the component that called it is gone', async () => {
    const gate = deferred()
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (call === 'v1|Alpha|' ? gate.promise : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      const caller = effectScope()
      const chain = caller.run(() => tree.expandChain({ id: 'v1' }, ['Alpha']))!
      await settle()
      caller.stop()
      gate.resolve()
      expect(await chain).toEqual(['Alpha'])
    })
  })

  test('expandChain resolves in an async setup on a server', async () => {
    const app = createSSRApp({
      async setup() {
        const tree = useNodeTree(source(ONE, { calls: [] }), [{ id: 'v1' }], {
          transport: { calls: [] },
        })
        const opened = await tree.expandChain({ id: 'v1' }, ['Alpha'])
        return () => opened.join()
      },
    })
    expect(await renderToString(app)).toBe('Alpha')
  })

  test('waits for a refresh that takes over from the re-read', async () => {
    const gate = deferred()
    let reads = 0
    const fixture: Fixture = {
      tree: { v1: { '': [node('a', null, 'leaf')] } },
      hold: (call) => {
        if (call !== 'v1||') return undefined
        reads += 1
        return reads === 2 ? never : reads === 3 ? gate.promise : undefined
      },
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      fixture.tree['v1']!['']!.push(node('new.md', null, 'leaf'))
      void tree.invalidate({ id: 'v1' }, null)
      const found = reveal({ tree, item: { id: 'v1' } }, 'new.md', [])
      await settle()
      void tree.refresh()
      await settle()
      gate.resolve()
      expect(await found).toBe(true)
    })
  })

  test('expandChain follows the read that replaced it', async () => {
    let reads = 0
    const fixture: Fixture = {
      ...ONE,
      hold: (call) => (call === 'v1|Alpha|' && ++reads === 1 ? never : undefined),
    }
    await withTree(fixture, [{ id: 'v1' }], async (tree) => {
      void tree.toggle(rowFor(tree.rows.value, 'Alpha'))
      const chain = tree.expandChain({ id: 'v1' }, ['Alpha'])
      void tree.invalidate({ id: 'v1' }, 'Alpha')
      await chain
      expect(labels(tree.rows.value)).toContain('Alpha/a1.md')
    })
  })
})

describe('immediate: false', () => {
  test('refresh in the tick that changes the scope shows the new item', async () => {
    const two: Fixture = {
      tree: { v1: { '': [node('a', null, 'leaf')] }, v2: { '': [node('b', null, 'leaf')] } },
    }
    const transport: MockTransport = { calls: [] }
    const scope = ref<ScopeTarget[]>([{ id: 'v1' }])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source(two, transport), scope, { transport, immediate: false })
      })
      await tree.refresh()
      expect(labels(tree.rows.value)).toEqual(['a'])
      scope.value = [{ id: 'v2' }]
      await tree.refresh()
      expect(labels(tree.rows.value)).toEqual(['b'])
      expect(tree.settled.value).toBe(true)
    } finally {
      running.stop()
    }
  })
})

describe('transport', () => {
  test('is read again on every call, for roots as for branches', async () => {
    const first: MockTransport = { calls: [] }
    const second: MockTransport = { calls: [] }
    const options = { transport: first }
    const byTransport = defineNodeSource<ScopeTarget, MockTransport>({
      id: 'by-transport',
      async list({ parent, transport }) {
        transport.calls.push(parent ?? '(root)')
        const nodes = parent === null ? [node('a', null, 'container', true)] : []
        return { nodes, truncated: false, cursor: null }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(byTransport, ref([{ id: 'v1' }]), options)
      })
      await settle()
      await tree.expandChain({ id: 'v1' }, ['a'])
      options.transport = second
      await tree.refresh()
      expect(first.calls).toEqual(['(root)', 'a'])
      expect(second.calls.sort()).toEqual(['(root)', 'a'])
    } finally {
      running.stop()
    }
  })
})
