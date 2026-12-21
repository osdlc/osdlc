import { describe, expect, test } from 'vitest'
import { shallowRef } from 'vue'
import { defineStaticSource, entriesFromPaths } from '../src/defineStaticSource.ts'
import { useMarkerRollup } from '../src/useMarkerRollup.ts'
import type { ScopeTarget } from '../src/useScopedRead.ts'
import { vaultPaths } from './paths.fixture.ts'

/**
 * The time budgets. The budget is the target on a developer
 * machine; the assertion allows `SLACK` times it, so a slow CI runner does not
 * fail it. Each case runs `RUNS` times and keeps the fastest, which measures
 * the code rather than a GC pause, a cold JIT or a stretch on a busy machine's
 * efficiency cores.
 */
const ROLLUP_BUDGET_MS = 20
const BUILD_BUDGET_MS = 50
const SLACK = 3
const RUNS = 10

function fastest(runs: number, body: () => void): number {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    body()
    best = Math.min(best, performance.now() - start)
  }
  return best
}

const dirname = (path: string): string | null => {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? null : path.slice(0, cut)
}

describe('time budgets', () => {
  const all = vaultPaths(50_000)

  test(`roll-up of 10,000 markers in a 50,000-path tree < ${ROLLUP_BUDGET_MS} ms`, () => {
    const source = defineStaticSource<ScopeTarget, null>('budget', entriesFromPaths(all))
    const markers = new Map<string, 'added' | 'modified'>()
    // A prime stride spreads the 10,000 marks over every folder.
    for (let k = 0; k < 10_000; k++) {
      markers.set(all[(k * 7919) % all.length]!, k % 2 ? 'added' : 'modified')
    }
    expect(markers.size).toBe(10_000)

    const ms = fastest(RUNS, () => {
      const rollup = useMarkerRollup(shallowRef(markers), {
        parentOf: dirname,
        compare: source.compare,
        fold: (acc: number | undefined) => (acc ?? 0) + 1,
      })
      // Reading forces both the fold and the tree-order sort.
      expect(rollup.rolledUpOf('area-0')).toBe(1000)
      expect(rollup.addresses.value).toHaveLength(10_000)
    })
    // eslint-disable-next-line no-console -- the measured number belongs in the run log
    console.log(`roll-up: ${ms.toFixed(2)} ms (budget ${ROLLUP_BUDGET_MS} ms)`)
    expect(ms).toBeLessThan(ROLLUP_BUDGET_MS * SLACK)
  })

  test(`entriesFromPaths + root listing of 50,000 paths < ${BUILD_BUDGET_MS} ms`, async () => {
    let listing: Promise<unknown> = Promise.resolve()
    const ms = fastest(RUNS, () => {
      const source = defineStaticSource<ScopeTarget, null>('budget', entriesFromPaths(all))
      listing = source.list({
        item: { id: 'v1' },
        parent: null,
        cursor: null,
        transport: null,
        signal: new AbortController().signal,
      })
    })
    expect(((await listing) as { nodes: unknown[] }).nodes).toHaveLength(10)
    // eslint-disable-next-line no-console -- the measured number belongs in the run log
    console.log(`build + root list: ${ms.toFixed(2)} ms (budget ${BUILD_BUDGET_MS} ms)`)
    expect(ms).toBeLessThan(BUILD_BUDGET_MS * SLACK)
  })
})
