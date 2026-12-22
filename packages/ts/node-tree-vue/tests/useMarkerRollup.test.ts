import { describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref, shallowRef, type Ref } from 'vue'
import { useMarkerRollup, type MarkerRollup } from '../src/useMarkerRollup.ts'
import { defineNodeSource, useNodeTree } from '../src/useNodeTree.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

type Kind = 'added' | 'modified' | 'deleted'
type Counts = Partial<Record<Kind, number>>

const dirname = (path: string): string | null => {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? null : path.slice(0, cut)
}

/** Folders first, then by name: the order a file tree shows siblings in. */
function foldersFirst(folders: ReadonlySet<string>) {
  return (a: string, b: string): number => {
    const fa = folders.has(a) ? 0 : 1
    const fb = folders.has(b) ? 0 : 1
    return fa - fb || (a < b ? -1 : a > b ? 1 : 0)
  }
}

const count = (acc: Counts | undefined, kind: Kind): Counts => {
  const out = acc ?? {}
  out[kind] = (out[kind] ?? 0) + 1
  return out
}

function rollupOf(
  markers: Ref<ReadonlyMap<string, Kind>>,
  folders: ReadonlySet<string> = new Set(),
): MarkerRollup<Kind, Counts> {
  return useMarkerRollup(markers, {
    parentOf: dirname,
    fold: count,
    compare: foldersFirst(folders),
  })
}

describe('useMarkerRollup', () => {
  test('folds descendants into every ancestor without loading any branch', async () => {
    const listed: string[] = []
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'throws-on-a',
      async list({ parent }) {
        listed.push(parent ?? '')
        if (parent === 'a') throw new Error('a must not be listed')
        return {
          nodes: [{ address: 'a', parent: null, label: 'a', kind: 'container', hasChildren: true }],
          truncated: false,
          cursor: null,
        }
      },
    })
    const scope = effectScope()
    try {
      const rollup = scope.run(() => {
        useNodeTree(source, ref([{ id: 'v1' }]), { transport: null })
        return rollupOf(
          shallowRef(
            new Map<string, Kind>([
              ['a/b/c.md', 'modified'],
              ['a/d.md', 'added'],
            ]),
          ),
        )
      })!
      await nextTick()
      expect(rollup.rolledUpOf('a')).toEqual({ modified: 1, added: 1 })
      expect(rollup.rolledUpOf('a/b')).toEqual({ modified: 1 })
      expect(rollup.rolledUpOf('a/d.md')).toBeUndefined()
      expect(rollup.markerOf('a/d.md')).toBe('added')
      expect(rollup.markerOf('a')).toBeUndefined()
      expect(listed).not.toContain('a')
    } finally {
      scope.stop()
    }
  })

  test('a marker on a folder is its own, and also counts in the folders above it', () => {
    const markers = shallowRef<ReadonlyMap<string, Kind>>(
      new Map([
        ['a/b', 'deleted'],
        ['a/b/c.md', 'deleted'],
      ]),
    )
    const rollup = rollupOf(markers)
    expect(rollup.markerOf('a/b')).toBe('deleted')
    expect(rollup.rolledUpOf('a/b')).toEqual({ deleted: 1 })
    expect(rollup.rolledUpOf('a')).toEqual({ deleted: 2 })
  })

  test('removing a marker clears it from every ancestor', () => {
    const markers = shallowRef<ReadonlyMap<string, Kind>>(
      new Map([
        ['a/b/c.md', 'modified'],
        ['x/y.md', 'added'],
      ]),
    )
    const rollup = rollupOf(markers)
    expect(rollup.rolledUpOf('a/b')).toEqual({ modified: 1 })
    markers.value = new Map([['x/y.md', 'added']])
    expect(rollup.rolledUpOf('a/b')).toBeUndefined()
    expect(rollup.rolledUpOf('a')).toBeUndefined()
    expect(rollup.rolledUpOf('x')).toEqual({ added: 1 })
  })

  test('swapping the whole map replaces every marker and roll-up', () => {
    const markers = shallowRef<ReadonlyMap<string, Kind>>(new Map([['a/b.md', 'added']]))
    const rollup = rollupOf(markers)
    markers.value = new Map([['q/r/s.md', 'deleted']])
    expect(rollup.markerOf('a/b.md')).toBeUndefined()
    expect(rollup.rolledUpOf('a')).toBeUndefined()
    expect(rollup.rolledUpOf('q')).toEqual({ deleted: 1 })
    expect(rollup.addresses.value).toEqual(['q/r/s.md'])
  })

  test('addresses are in tree order, as the source sorts siblings', () => {
    // Path order would put `a/a.md` before `a/b/c.md`; folders first does not.
    const folders = new Set(['a', 'a/b', 'z'])
    const markers = shallowRef<ReadonlyMap<string, Kind>>(
      new Map([
        ['top.md', 'added'],
        ['a/a.md', 'added'],
        ['z/q.md', 'added'],
        ['a/b/c.md', 'added'],
        ['a/b', 'modified'],
      ]),
    )
    const rollup = rollupOf(markers, folders)
    expect(rollup.addresses.value).toEqual(['a/b', 'a/b/c.md', 'a/a.md', 'z/q.md', 'top.md'])
  })

  test('next and previous step in tree order, wrap, and start from unmarked addresses', () => {
    const folders = new Set(['a', 'a/b'])
    const markers = shallowRef<ReadonlyMap<string, Kind>>(
      new Map([
        ['a/b/c.md', 'added'],
        ['a/z.md', 'added'],
        ['top.md', 'added'],
      ]),
    )
    const rollup = rollupOf(markers, folders)
    expect(rollup.next(null)).toBe('a/b/c.md')
    expect(rollup.previous(null)).toBe('top.md')
    expect(rollup.next('a/b/c.md')).toBe('a/z.md')
    expect(rollup.next('top.md')).toBe('a/b/c.md')
    expect(rollup.previous('a/b/c.md')).toBe('top.md')
    // `a/m.md` is not marked: it sits between `a/b/c.md` and `a/z.md`.
    expect(rollup.next('a/m.md')).toBe('a/z.md')
    expect(rollup.previous('a/m.md')).toBe('a/b/c.md')
    // A folder comes before everything under it.
    expect(rollup.next('a/b')).toBe('a/b/c.md')
    expect(rollup.ancestorsOf('a/b/c.md')).toEqual(['a', 'a/b'])
  })

  test('no markers: nothing marked, nothing to step to', () => {
    const rollup = rollupOf(shallowRef<ReadonlyMap<string, Kind>>(new Map()))
    expect(rollup.addresses.value).toEqual([])
    expect(rollup.next(null)).toBeNull()
    expect(rollup.previous('a')).toBeNull()
  })
})
