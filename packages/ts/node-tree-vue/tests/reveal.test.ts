import { describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref, watch } from 'vue'
import { reveal } from '../src/reveal.ts'
import {
  defineNodeSource,
  useNodeTree,
  type TreeNode,
  type UseNodeTree,
} from '../src/useNodeTree.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'

/**
 * `reveal` without a pane: open the chain, find the row. These pin the two
 * waits it owes the host — on a root read the host's own scope change has
 * only just asked for, and on an ancestor branch already being fetched.
 */

const item: ScopeTarget = { id: 'v1' }

function node(address: string, parent: string | null, kind: 'container' | 'leaf'): TreeNode {
  return { address, parent, label: address, kind, hasChildren: kind === 'container' }
}

/** Poll until `test` holds, or throw naming what never arrived. */
async function waitFor(what: string, test: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (test()) return
    await new Promise((done) => setTimeout(done, 5))
  }
  throw new Error(`never arrived: ${what}`)
}

const addresses = (tree: UseNodeTree<ScopeTarget>) =>
  tree.rows.value.filter((row) => row.role === 'node').map((row) => row.node!.address)

describe('reveal', () => {
  test('waits for the root read a scope change in the same tick asked for', async () => {
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'widening',
      async list({ parent }) {
        await new Promise((done) => setTimeout(done, 10))
        const nodes =
          parent === null
            ? [node('a.md', null, 'leaf'), node('d', null, 'container')]
            : [node('d/x.md', 'd', 'leaf')]
        return { nodes, truncated: false, cursor: null }
      },
    })
    const wanted = ref(false)
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, () => (wanted.value ? [item] : []), { transport: null })
      })
      await waitFor('the empty scope to settle', () => tree.settled.value)

      // The scope widens and the reveal is asked for in the same tick, before
      // the seam's scope watcher has run.
      wanted.value = true
      expect(await reveal({ tree, item }, 'a.md', [])).toBe(true)
    } finally {
      running.stop()
    }
  })

  test('waits for the root read when a later watcher in the same flush reveals', async () => {
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'widening',
      async list({ parent }) {
        await new Promise((done) => setTimeout(done, 10))
        const nodes =
          parent === null ? [node('d', null, 'container')] : [node('d/x.md', 'd', 'leaf')]
        return { nodes, truncated: false, cursor: null }
      },
    })
    const flag = ref(false)
    const wanted = ref(false)
    const results: Promise<boolean>[] = []
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, () => (wanted.value ? [item] : []), { transport: null })
        // A host shape: one watcher widens the scope, a later one
        // on the same flag reveals.
        watch(flag, (on) => {
          wanted.value = on
        })
        watch(flag, () => {
          results.push(reveal({ tree, item }, 'd/x.md', ['d']))
        })
      })
      await waitFor('the empty scope to settle', () => tree.settled.value)

      flag.value = true
      await nextTick()
      expect(results).toHaveLength(1)
      expect(await results[0]).toBe(true)
    } finally {
      running.stop()
    }
  })

  test('opens nothing for an item the host drops from scope in the same tick', async () => {
    const asked: (string | null)[] = []
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'leaving',
      async list({ parent }) {
        asked.push(parent)
        const nodes =
          parent === null ? [node('d', null, 'container')] : [node('d/x.md', 'd', 'leaf')]
        return { nodes, truncated: false, cursor: null }
      },
    })
    const scope = ref<ScopeTarget[]>([item])
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, scope, { transport: null })
      })
      await waitFor('the root page', () => addresses(tree).includes('d'))

      const found = reveal({ tree, item }, 'd/x.md', ['d'])
      scope.value = []
      expect(await found).toBe(false)
      expect(asked).toEqual([null])
    } finally {
      running.stop()
    }
  })

  test('waits for an ancestor branch whose fetch is already in flight', async () => {
    let openA!: () => void
    const slowA = new Promise<void>((done) => (openA = done))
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
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, [item], { transport: null })
      })
      await waitFor('the root page', () => addresses(tree).includes('a'))

      // A click opened `a`; its first page is still out when the reveal starts.
      const aRow = tree.rows.value.find((row) => row.node?.address === 'a')!
      void tree.toggle(aRow)
      const found = reveal({ tree, item }, 'a/x.md', ['a'])
      setTimeout(openA, 20)
      expect(await found).toBe(true)
    } finally {
      running.stop()
    }
  })

  test('stops at a page that fails, rather than asking for it again', async () => {
    let pages = 0
    let broken = true
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'broken-page',
      async list({ cursor }) {
        if (cursor === null) {
          return { nodes: [node('a.md', null, 'leaf')], truncated: true, cursor: '1' }
        }
        pages += 1
        if (broken) throw new Error('page 2 is down')
        return { nodes: [node('b.md', null, 'leaf')], truncated: false, cursor: null }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, [item], { transport: null })
      })
      await waitFor('the root page', () => addresses(tree).includes('a.md'))
      expect(await reveal({ tree, item }, 'b.md', [])).toBe(false)
      expect(pages).toBe(1)

      // The next reveal is a new ask, so it retries the page, once.
      expect(await reveal({ tree, item }, 'b.md', [])).toBe(false)
      expect(pages).toBe(2)
      broken = false
      expect(await reveal({ tree, item }, 'b.md', [])).toBe(true)
      expect(pages).toBe(3)
    } finally {
      running.stop()
    }
  })

  test('stops when a page that was already in flight fails', async () => {
    let pages = 0
    let fail!: (error: Error) => void
    const source = defineNodeSource<ScopeTarget, null>({
      id: 'broken-page-in-flight',
      async list({ cursor }) {
        if (cursor !== null) {
          pages += 1
          return new Promise((_, reject) => (fail = reject))
        }
        return { nodes: [node('a.md', null, 'leaf')], truncated: true, cursor: '1' }
      },
    })
    const running = effectScope()
    try {
      let tree!: UseNodeTree<ScopeTarget>
      running.run(() => {
        tree = useNodeTree(source, [item], { transport: null })
      })
      await waitFor('the root page', () => addresses(tree).includes('a.md'))
      void tree.loadMore(tree.rows.value.find((row) => row.role === 'more')!)
      const found = reveal({ tree, item }, 'b.md', [])
      setTimeout(() => fail(new Error('page 2 is down')), 10)
      expect(await found).toBe(false)
      expect(pages).toBe(1)
    } finally {
      running.stop()
    }
  })
})
