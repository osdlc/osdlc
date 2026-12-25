/**
 * The palette contribution registry, with no window and no Nuxt: a claim
 * follows its source, is keyed by a string, is dropped when its scope is
 * disposed, its groups resolve to rows that run their own runner, and async
 * sources answer newest-request-wins.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import {
  contributePaletteIn,
  contributedItemKey,
  createPaletteSourceRunner,
  paletteContributionFor,
  resetPaletteContributions,
  resolvePaletteContribution,
  sourceItemKey,
  type CommandPaletteContribution,
  type PaletteItem,
  type PaletteSource,
} from '../../app/utils/paletteContribution'

afterEach(() => resetPaletteContributions())

describe('claims', () => {
  test('a claim shows in its window and follows its source', async () => {
    const scope = effectScope()
    const foot = ref('one')
    scope.run(() => contributePaletteIn('dashboard', () => ({ foot: foot.value })))
    expect(paletteContributionFor('dashboard')?.foot).toBe('one')
    foot.value = 'two'
    await nextTick()
    expect(paletteContributionFor('dashboard')?.foot).toBe('two')
    scope.stop()
  })

  test('another key does not see it', () => {
    const scope = effectScope()
    scope.run(() => contributePaletteIn('dashboard', { foot: 'workbench' }))
    expect(paletteContributionFor('other')).toBeNull()
    scope.stop()
  })

  test('it is cleared when the contributor unmounts', () => {
    const scope = effectScope()
    scope.run(() => contributePaletteIn('dashboard', { foot: 'x' }))
    scope.stop()
    expect(paletteContributionFor('dashboard')).toBeNull()
  })

  test('the disposer clears it early', () => {
    const scope = effectScope()
    const dispose = scope.run(() => contributePaletteIn('dashboard', { foot: 'x' }))!
    dispose()
    expect(paletteContributionFor('dashboard')).toBeNull()
    scope.stop()
  })

  test('the latest claim wins, and the earlier one returns when it goes', () => {
    const a = effectScope()
    const b = effectScope()
    a.run(() => contributePaletteIn('dashboard', { foot: 'a' }))
    b.run(() => contributePaletteIn('dashboard', { foot: 'b' }))
    expect(paletteContributionFor('dashboard')?.foot).toBe('b')
    b.stop()
    expect(paletteContributionFor('dashboard')?.foot).toBe('a')
    a.stop()
  })

  test('a null source contributes nothing', () => {
    const scope = effectScope()
    scope.run(() => contributePaletteIn('dashboard', null))
    expect(paletteContributionFor('dashboard')).toBeNull()
    scope.stop()
  })
})

describe('resolvePaletteContribution', () => {
  test('rows get namespaced keys, text hints and their own runner', async () => {
    const ran: string[] = []
    const lead = { component: { render: () => null }, props: { severity: 'error' } }
    const contribution: CommandPaletteContribution = {
      groups: [
        {
          label: 'In Projects',
          items: [
            {
              key: 'safe',
              label: 'Fix 3 safe issues here',
              hint: 'At once, with Undo',
              run: () => void ran.push('safe'),
            },
            { key: 'a.md', label: 'a.md', hint: 'Projects', lead, run: () => void ran.push('a') },
          ],
        },
      ],
    }
    const out = resolvePaletteContribution(contribution)
    const safeKey = contributedItemKey(0, 'safe')
    expect(out.groups).toEqual([
      {
        label: 'In Projects',
        items: [
          {
            key: safeKey,
            label: 'Fix 3 safe issues here',
            trailingText: 'At once, with Undo',
            disabled: undefined,
          },
          {
            key: contributedItemKey(0, 'a.md'),
            label: 'a.md',
            trailingText: 'Projects',
            disabled: undefined,
          },
        ],
      },
    ])
    await out.runners.get(safeKey)!()
    expect(ran).toEqual(['safe'])
    expect(out.leads.get(contributedItemKey(0, 'a.md'))).toBe(lead)
    expect(out.leads.has(safeKey)).toBe(false)
  })

  test('no contribution resolves to nothing', () => {
    const out = resolvePaletteContribution(null)
    expect(out.groups).toEqual([])
    expect(out.runners.size).toBe(0)
  })

  test('contributed keys cannot collide with nav or command ids', () => {
    expect(contributedItemKey(0, 'nav:/x')).toMatch(/^contrib:/)
  })
})

const row = (key: string): PaletteItem => ({ key, label: key, run: () => {} })

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('async sources, newest request wins', () => {
  test('a source is asked with the query, scope and a signal, and its rows resolve under its id', async () => {
    const seen: unknown[] = []
    const source: PaletteSource = {
      id: 'records',
      label: 'Records',
      search: async (query, { scope, signal }) => {
        seen.push([query, scope, signal.aborted])
        return [row('t1')]
      },
    }
    const out = await createPaletteSourceRunner().run([source], 'ta', 'records')
    expect(seen).toEqual([['ta', 'records', false]])
    expect(out?.failed).toBe(false)
    expect(out?.rows.groups).toEqual([
      {
        label: 'Records',
        items: [
          {
            key: sourceItemKey('records', 't1'),
            label: 't1',
            trailingText: undefined,
            disabled: undefined,
          },
        ],
      },
    ])
    expect(out?.rows.runners.has(sourceItemKey('records', 't1'))).toBe(true)
  })

  test('a newer run aborts the older one and the older one resolves null, even answering late', async () => {
    const first = deferred<PaletteItem[]>()
    const signals: AbortSignal[] = []
    const source: PaletteSource = {
      id: 's',
      search: (query, { signal }) => {
        signals.push(signal)
        return query === 'a' ? first.promise : Promise.resolve([row('b-row')])
      },
    }
    const runner = createPaletteSourceRunner()
    const older = runner.run([source], 'a')
    const newer = await runner.run([source], 'ab')
    expect(signals[0]!.aborted).toBe(true)
    expect(signals[1]!.aborted).toBe(false)
    first.resolve([row('a-row')])
    expect(await older).toBeNull()
    expect(newer?.rows.groups[0]!.items.map((i) => i.label)).toEqual(['b-row'])
  })

  test('rows may be class instances', async () => {
    const ran: string[] = []
    class Row {
      constructor(readonly key: string) {}
      get label() {
        return `Row ${this.key}`
      }
      run() {
        ran.push('ran')
      }
    }
    const out = await createPaletteSourceRunner().run(
      [{ id: 's', search: async () => [new Row('a')] }],
      'x',
    )
    expect(out?.rows.groups[0]!.items[0]!.label).toBe('Row a')
    await out!.rows.runners.get(sourceItemKey('s', 'a'))!()
    expect(ran).toEqual(['ran'])
  })

  test('cancel aborts the run in flight and drops its rows', async () => {
    const gate = deferred<PaletteItem[]>()
    let signal!: AbortSignal
    const runner = createPaletteSourceRunner()
    const run = runner.run(
      [{ id: 's', search: (_q, ctx) => ((signal = ctx.signal), gate.promise) }],
      'x',
    )
    runner.cancel()
    gate.resolve([row('late')])
    expect(signal.aborted).toBe(true)
    expect(await run).toBeNull()
  })

  test('minChars and scopes decide which sources are asked', async () => {
    const asked: string[] = []
    const mk = (id: string, extra: Partial<PaletteSource>): PaletteSource => ({
      id,
      search: async () => (asked.push(id), []),
      ...extra,
    })
    const sources = [
      mk('any', {}),
      mk('long', { minChars: 3 }),
      mk('cmds', { scopes: ['commands'] }),
    ]
    const runner = createPaletteSourceRunner()
    await runner.run(sources, 'ab')
    expect(asked.splice(0)).toEqual(['any', 'cmds'])
    await runner.run(sources, 'abc', 'records')
    expect(asked.splice(0)).toEqual(['any', 'long'])
  })

  test('a failing source marks the run failed and the others still answer', async () => {
    const bad: PaletteSource = {
      id: 'bad',
      search: async () => {
        throw new Error('down')
      },
    }
    const aborted: PaletteSource = {
      id: 'aborted',
      search: async () => {
        throw new DOMException('x', 'AbortError')
      },
    }
    const good: PaletteSource = { id: 'good', label: 'Good', search: async () => [row('g')] }
    const out = await createPaletteSourceRunner().run([bad, good], 'q')
    expect(out?.failed).toBe(true)
    expect(out?.rows.groups.map((g) => g.items.length)).toEqual([1])
    // Not replaced by a newer run, so the source stopped itself, such as on its own timeout.
    const timedOut = await createPaletteSourceRunner().run([aborted, good], 'q')
    expect(timedOut?.failed).toBe(true)
  })
})

describe('without a shell', () => {
  test('a page contributes a static group and a source under its own key, no window involved', async () => {
    const scope = effectScope()
    const ran: string[] = []
    const contribution: CommandPaletteContribution = {
      placeholder: 'Search the dashboard',
      groups: [
        {
          label: 'Actions',
          items: [{ key: 'new', label: 'New task', run: () => void ran.push('new') }],
        },
      ],
      sources: [{ id: 'records', label: 'Records', search: async (q) => [row(q)] }],
    }
    scope.run(() => contributePaletteIn('dashboard', contribution))
    const claimed = paletteContributionFor('dashboard')!
    expect(claimed.placeholder).toBe('Search the dashboard')
    const staticRows = resolvePaletteContribution(claimed)
    await staticRows.runners.get(contributedItemKey(0, 'new'))!()
    expect(ran).toEqual(['new'])
    const found = await createPaletteSourceRunner().run(claimed.sources!, 'tom')
    expect(found?.rows.groups[0]!.items[0]!.label).toBe('tom')
    scope.stop()
    expect(paletteContributionFor('dashboard')).toBeNull()
  })
})
