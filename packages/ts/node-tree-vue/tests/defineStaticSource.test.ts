import { describe, expect, test } from 'vitest'
import {
  compareKindThenLabel,
  defineStaticSource,
  entriesFromPaths,
  entriesFromTree,
  parentOfPath,
  type StaticEntry,
} from '../src/defineStaticSource.ts'
import { defineNodeSource, type NodeSource, type TreeNode } from '../src/useNodeTree.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

const item: ScopeTarget = { id: 'v1' }

async function list(source: NodeSource<ScopeTarget, null>, parent: string | null) {
  return source.list({
    item,
    parent,
    cursor: null,
    transport: null,
    signal: new AbortController().signal,
  })
}

/** Every node, depth first, as a tree that opened everything would show it. */
async function walk(source: NodeSource<ScopeTarget, null>): Promise<string[]> {
  const out: string[] = []
  async function visit(parent: string | null, depth: number): Promise<void> {
    const page = await list(source, parent)
    expect(page.truncated).toBe(false)
    for (const node of page.nodes) {
      out.push(
        `${'  '.repeat(depth)}${node.kind}:${node.address}:${node.label}:${node.hasChildren}`,
      )
      if (node.kind === 'container') await visit(node.address, depth + 1)
    }
  }
  await visit(null, 0)
  return out
}

/** `n` paths spread over `folders` folders, two levels deep, shuffled. */
function paths(n: number, folders: number): string[] {
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const f = i % folders
    out.push(`top${f % 10}/f${f}/file-${i}.md`)
  }
  // Deterministic shuffle, so input order is not sorted order.
  let seed = 7
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 16807) % 2147483647
    const j = seed % (i + 1)
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** The source a host would write by hand over the same paths. */
function handWritten(all: string[]): NodeSource<ScopeTarget, null> {
  const collator = new Intl.Collator()
  const children = new Map<string, Map<string, TreeNode>>()
  const add = (parent: string, node: TreeNode) => {
    let level = children.get(parent)
    if (!level) children.set(parent, (level = new Map()))
    level.set(node.address, node)
  }
  for (const path of all) {
    const parts = path.split('/')
    for (let i = 0; i < parts.length; i++) {
      const address = parts.slice(0, i + 1).join('/')
      const parent = parts.slice(0, i).join('/')
      const leaf = i === parts.length - 1
      add(parent, {
        address,
        parent: parent === '' ? null : parent,
        label: parts[i]!,
        kind: leaf ? 'leaf' : 'container',
        hasChildren: !leaf,
      })
    }
  }
  return defineNodeSource<ScopeTarget, null>({
    id: 'hand',
    async list({ parent }) {
      const nodes = [...(children.get(parent ?? '')?.values() ?? [])].sort(
        (a, b) =>
          (a.kind === 'container' ? 0 : 1) - (b.kind === 'container' ? 0 : 1) ||
          collator.compare(a.label, b.label) ||
          (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
      )
      return { nodes, truncated: false, cursor: null }
    },
  })
}

describe('entriesFromPaths', () => {
  test('derives each folder once, before its first child', () => {
    expect(entriesFromPaths(['a/b/c.md', 'a/d.md', 'e.md'])).toEqual([
      { address: 'a', parent: null, label: 'a', kind: 'container' },
      { address: 'a/b', parent: 'a', label: 'b', kind: 'container' },
      { address: 'a/b/c.md', parent: 'a/b', label: 'c.md', kind: 'leaf' },
      { address: 'a/d.md', parent: 'a', label: 'd.md', kind: 'leaf' },
      { address: 'e.md', parent: null, label: 'e.md', kind: 'leaf' },
    ])
  })

  test('a path that is also a folder becomes a container; duplicates collapse', () => {
    const entries = entriesFromPaths(['a', 'a/b.md', 'a/b.md'])
    expect(entries).toEqual([
      { address: 'a', parent: null, label: 'a', kind: 'container' },
      { address: 'a/b.md', parent: 'a', label: 'b.md', kind: 'leaf' },
    ])
  })
})

describe('entriesFromTree', () => {
  const nodes = [
    {
      key: 'chapter:a',
      label: 'Chapter A',
      children: [
        { key: 'a/two', label: 'Two' },
        { key: 'a/one', label: 'One' },
      ],
    },
    { key: 'chapter:b', label: 'Chapter B', children: [{ key: 'b/only', label: 'Only' }] },
    { key: 'chapter:c', label: 'Chapter C', children: [] },
  ]

  test('flattens a two-level tree, parents before children, in input order', () => {
    expect(entriesFromTree(nodes)).toEqual([
      { address: 'chapter:a', parent: null, label: 'Chapter A', kind: 'container' },
      { address: 'a/two', parent: 'chapter:a', label: 'Two', kind: 'leaf' },
      { address: 'a/one', parent: 'chapter:a', label: 'One', kind: 'leaf' },
      { address: 'chapter:b', parent: null, label: 'Chapter B', kind: 'container' },
      { address: 'b/only', parent: 'chapter:b', label: 'Only', kind: 'leaf' },
      { address: 'chapter:c', parent: null, label: 'Chapter C', kind: 'container' },
    ])
  })

  test("defineStaticSource with compare: 'input' lists the same tree", async () => {
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromTree(nodes), {
      compare: 'input',
    })
    expect(await walk(source)).toEqual([
      'container:chapter:a:Chapter A:true',
      '  leaf:a/two:Two:false',
      '  leaf:a/one:One:false',
      'container:chapter:b:Chapter B:true',
      '  leaf:b/only:Only:false',
      'container:chapter:c:Chapter C:false',
    ])
  })

  test('an empty tree gives no entries', () => {
    expect(entriesFromTree([])).toEqual([])
  })

  test('nests below two levels, each parent before its children', () => {
    const deep = [
      {
        key: 'a',
        label: 'A',
        children: [{ key: 'a/b', label: 'B', children: [{ key: 'a/b/c', label: 'C' }] }],
      },
    ]
    expect(entriesFromTree(deep)).toEqual([
      { address: 'a', parent: null, label: 'A', kind: 'container' },
      { address: 'a/b', parent: 'a', label: 'B', kind: 'container' },
      { address: 'a/b/c', parent: 'a/b', label: 'C', kind: 'leaf' },
    ])
  })

  test('a repeated key reaches the source, which keeps the first', async () => {
    const twice = [
      { key: 'x', label: 'First', children: [{ key: 'x/1', label: 'One' }] },
      { key: 'x', label: 'Second', children: [{ key: 'x/2', label: 'Two' }] },
    ]
    expect(entriesFromTree(twice).map((entry) => entry.address)).toEqual(['x', 'x/1', 'x', 'x/2'])
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromTree(twice), {
      compare: 'input',
    })
    expect(await walk(source)).toEqual([
      'container:x:First:true',
      '  leaf:x/1:One:false',
      '  leaf:x/2:Two:false',
    ])
  })
})

describe('defineStaticSource', () => {
  test('nests, sorts folders first then by name, and reports hasChildren', async () => {
    const source = defineStaticSource<ScopeTarget, null>('static', [
      ...entriesFromPaths(['b.md', 'a/x10.md', 'a/x9.md', 'Z/q.md', 'c.md']),
      { address: 'empty', parent: null, label: 'empty', kind: 'container' },
    ])
    expect(await walk(source)).toEqual([
      'container:a:a:true',
      '  leaf:a/x10.md:x10.md:false',
      '  leaf:a/x9.md:x9.md:false',
      'container:empty:empty:false',
      'container:Z:Z:true',
      '  leaf:Z/q.md:q.md:false',
      'leaf:b.md:b.md:false',
      'leaf:c.md:c.md:false',
    ])
  })

  test('compare orders siblings the way list does, and parentOf answers from the entries', async () => {
    const source = defineStaticSource<ScopeTarget, null>('s', entriesFromPaths(['b.md', 'a/c.md']))
    const root = (await list(source, null)).nodes.map((n) => n.address)
    expect([...root].reverse().sort(source.compare)).toEqual(root)
    expect(source.parentOf('a/c.md')).toBe('a')
    expect(source.parentOf('a')).toBeNull()
  })

  test('compare puts siblings with one label in the order list shows them', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      's',
      entriesFromTree([
        { key: 'q', label: 'Setup' },
        { key: 'p', label: 'Setup' },
      ]),
    )
    const shown = (await list(source, null)).nodes.map((n) => n.address)
    expect(shown).toEqual(['q', 'p'])
    expect(['p', 'q'].sort(source.compare)).toEqual(shown)
  })

  test('absolute paths nest under the address `` that starts them', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      's',
      entriesFromPaths(['/etc/hosts', '/usr', 'relative.md']),
    )
    expect(await walk(source)).toEqual([
      'container::/:true',
      '  container:/etc:etc:true',
      '    leaf:/etc/hosts:hosts:false',
      '  leaf:/usr:usr:false',
      'leaf:relative.md:relative.md:false',
    ])
  })

  test("compare: 'input' keeps the order given", async () => {
    const entries: StaticEntry[] = [
      { address: 'z', parent: null, label: 'z', kind: 'leaf' },
      { address: 'a', parent: null, label: 'a', kind: 'container' },
    ]
    const source = defineStaticSource<ScopeTarget, null>('s', entries, { compare: 'input' })
    expect((await list(source, null)).nodes.map((n) => n.address)).toEqual(['z', 'a'])
  })

  test('replace swaps the entries for the next list', async () => {
    const source = defineStaticSource<ScopeTarget, null>('s', entriesFromPaths(['a.md']))
    source.replace(entriesFromPaths(['b.md']))
    expect((await list(source, null)).nodes.map((n) => n.address)).toEqual(['b.md'])
  })

  test('10,000 paths in 500 folders list the same tree as a hand-written source', async () => {
    const all = paths(10_000, 500)
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromPaths(all))
    expect(await walk(source)).toEqual(await walk(handWritten(all)))
  })

  test('a 2,000-child folder lists in one page with no more row', async () => {
    const all = Array.from({ length: 2000 }, (_, i) => `big/${i}.md`)
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromPaths(all))
    const page = await list(source, 'big')
    expect(page.nodes).toHaveLength(2000)
    expect(page.truncated).toBe(false)
    expect(page.cursor).toBeNull()
  })

  test('flat lists all 10,000 at the root in input order, labelled by full path', async () => {
    const all = paths(10_000, 500)
    const source = defineStaticSource<ScopeTarget, null>('static', entriesFromPaths(all), {
      flat: true,
    })
    const page = await list(source, null)
    expect(page.truncated).toBe(false)
    expect(page.nodes.map((n) => n.address)).toEqual(all)
    expect(page.nodes.map((n) => n.label)).toEqual(all)
    expect(page.nodes.every((n) => n.kind === 'leaf' && n.parent === null)).toBe(true)
  })

  test('flat: compare follows input order, so a roll-up steps in the order shown', async () => {
    const all = ['m.md', 'a/c.md', 'z/b.md']
    const source = defineStaticSource<ScopeTarget, null>('s', entriesFromPaths(all), { flat: true })
    const shown = (await list(source, null)).nodes.map((n) => n.address)
    expect(shown).toEqual(all)
    expect([...shown].reverse().sort(source.compare)).toEqual(shown)
  })

  test('a repeated address lists once, keeping the first entry', async () => {
    const source = defineStaticSource<ScopeTarget, null>('s', [
      { address: 'a', parent: null, label: 'first', kind: 'leaf' },
      { address: 'a', parent: null, label: 'second', kind: 'leaf' },
    ])
    const nodes = (await list(source, null)).nodes
    expect(nodes.map((n) => n.label)).toEqual(['first'])
  })

  test('repeated lists return the same node objects', async () => {
    const source = defineStaticSource<ScopeTarget, null>('s', entriesFromPaths(['a/b.md']))
    const first = await list(source, 'a')
    const second = await list(source, 'a')
    expect(second.nodes[0]).toBe(first.nodes[0]!)
  })
})

describe('parentOfPath', () => {
  test('is the folder above a path, or null at the top', () => {
    expect(parentOfPath('a/b/c.md')).toBe('a/b')
    expect(parentOfPath('a/b')).toBe('a')
    expect(parentOfPath('a')).toBeNull()
    expect(parentOfPath('top.md')).toBeNull()
  })

  test('agrees with entriesFromPaths on every entry', () => {
    for (const entry of entriesFromPaths(['x/y/z.md', 'x/w.md', 'q.md'])) {
      expect(parentOfPath(entry.address)).toBe(entry.parent)
    }
  })
})

describe('compareKindThenLabel', () => {
  test('puts containers first, then sorts by label', () => {
    const nodes = [
      { kind: 'leaf', label: 'b.md' },
      { kind: 'container', label: 'z' },
      { kind: 'leaf', label: 'a.md' },
      { kind: 'container', label: 'm' },
    ] as const
    expect([...nodes].sort(compareKindThenLabel).map((n) => n.label)).toEqual([
      'm',
      'z',
      'a.md',
      'b.md',
    ])
  })

  test('is the default sibling order of a static source', async () => {
    const source = defineStaticSource<ScopeTarget, null>(
      's',
      entriesFromPaths(['B.md', 'a.md', 'é/x.md', 'e/x.md', 'Z/x.md']),
    )
    const nodes = (await list(source, null)).nodes
    expect(nodes.map((n) => n.label)).toEqual(
      [...nodes].sort(compareKindThenLabel).map((n) => n.label),
    )
  })
})
