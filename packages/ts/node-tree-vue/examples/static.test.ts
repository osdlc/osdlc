import {
  compareKindThenLabel,
  defineStaticSource,
  entriesFromPaths,
  entriesFromTree,
  NodeTreeMarker,
  nextMarked,
  parentOfPath,
  previousMarked,
  reveal,
  useMarkerRollup,
  useNodeTree,
  type ScopeTarget,
} from '@osdlc/node-tree-vue'
import { expect, test } from 'vitest'
import { h, nextTick, shallowRef } from 'vue'

const item: ScopeTarget = { id: 'project' }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

const shown = (tree: ReturnType<typeof useNodeTree>): string[] =>
  tree.rows.value.filter((row) => row.role === 'node').map((row) => row.node!.address)

test('entriesFromPaths and defineStaticSource list in-memory paths', async () => {
  const source = defineStaticSource('example.paths', entriesFromPaths(['b.md', 'a/x.md', 'a/y.md']))
  const tree = useNodeTree(source, [item], { transport: null })
  await settle()
  // Containers come first, then labels in order.
  expect(shown(tree)).toEqual(['a', 'b.md'])
  expect(parentOfPath('a/x.md')).toBe('a')
  expect(parentOfPath('b.md')).toBeNull()
})

test('entriesFromTree keys nodes by `key`, and compare: "input" keeps the given order', async () => {
  const entries = entriesFromTree([
    { key: 'z', label: 'Zebra' },
    { key: 'a', label: 'Apple' },
  ])
  const source = defineStaticSource('example.nested', entries, { compare: 'input' })
  const tree = useNodeTree(source, [item], { transport: null })
  await settle()
  expect(shown(tree)).toEqual(['z', 'a'])
})

test('compareKindThenLabel puts containers before leaves', () => {
  const folder = { address: 'z', parent: null, label: 'z', kind: 'container' as const }
  const leaf = { address: 'a', parent: null, label: 'a', kind: 'leaf' as const }
  expect(compareKindThenLabel(folder, leaf)).toBeLessThan(0)
})

test('useMarkerRollup, reveal and nextMarked work without loading a branch', async () => {
  const source = defineStaticSource(
    'example.marked',
    entriesFromPaths(['a/b/c.md', 'a/d.md', 'z.md']),
  )
  const tree = useNodeTree(source, [item], { transport: null })
  await settle()

  const markers = shallowRef<ReadonlyMap<string, 'changed'>>(
    new Map([
      ['a/b/c.md', 'changed'],
      ['z.md', 'changed'],
    ]),
  )
  const rollup = useMarkerRollup(markers, {
    parentOf: source.parentOf,
    compare: source.compare,
    fold: (count: number | undefined) => (count ?? 0) + 1,
  })

  // The folder carries the count of marked files under it, though it is closed.
  expect(rollup.rolledUpOf('a')).toBe(1)
  expect(rollup.addresses.value).toEqual(['a/b/c.md', 'z.md'])
  // A host draws it with NodeTreeMarker in the pane's `row-meta` slot.
  expect(h(NodeTreeMarker, { tone: 'info', count: 1, label: '1 changed' }).type).toBe(
    NodeTreeMarker,
  )

  // reveal opens the ancestors and finds the row; no pane, so nothing takes focus.
  expect(await reveal({ tree, item }, 'a/b/c.md', rollup.ancestorsOf('a/b/c.md'))).toBe(true)
  expect(shown(tree)).toContain('a/b/c.md')

  // Stepping wraps: after the last marked address comes the first, and back.
  expect(await nextMarked({ tree, item }, rollup, 'z.md')).toBe('a/b/c.md')
  expect(await previousMarked({ tree, item }, rollup, 'a/b/c.md')).toBe('z.md')
})
