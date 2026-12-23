import { afterEach, describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import {
  defineScopedCommand,
  resolveFanOutStrategy,
  scopeSignature,
  setFanOutPolicy,
  useScopedRead,
  type ScopeTarget,
  type ScopedReadResult,
} from '../src/useScopedRead.ts'

/**
 * The fan-out seam, exercised against a mock transport. These tests are the
 * contract the views rely on: tagged rows in scope order, partial failure that
 * stays partial, stale runs that write nothing, an empty scope that reads
 * nothing, and — the load-bearing one — a command that graduates to
 * platform-side fan-out without its call site changing.
 */

/** A domain-shaped mock transport. Deliberately NOT a settings transport: the
 *  seam takes its client by injection and never assumes a method set. */
interface MockTransport {
  listIssues(path: string, subpath?: string): Promise<string[]>
  listIssuesAcrossScope(paths: string[]): Promise<{ path: string; issue: string }[]>
}

interface Recorded {
  calls: string[]
}

function mockTransport(
  perItem: Record<string, string[] | Error | { delayMs: number; rows: string[] }>,
  recorded: Recorded = { calls: [] },
): MockTransport & { recorded: Recorded } {
  return {
    recorded,
    async listIssues(path: string) {
      recorded.calls.push(path)
      const answer = perItem[path]
      if (answer instanceof Error) throw answer
      if (answer && !Array.isArray(answer)) {
        await new Promise((resolve) => setTimeout(resolve, answer.delayMs))
        return answer.rows
      }
      return answer ?? []
    },
    async listIssuesAcrossScope(paths: string[]) {
      recorded.calls.push(`ALL(${paths.join(',')})`)
      return paths.flatMap((path) => {
        const answer = perItem[path]
        const rows = Array.isArray(answer) ? answer : []
        return rows.map((issue) => ({ path, issue }))
      })
    },
  }
}

/** A client-side command: one `read` per scope item, no `readAll`. */
const listIssues = defineScopedCommand<string, ScopeTarget, MockTransport>({
  id: 'polish.lint.issues',
  read: ({ item, transport }) => transport.listIssues(item.id, item.subpath),
})

/** The same command, graduated: identical id and row type, plus a `readAll`. */
const listIssuesGraduated = defineScopedCommand<string, ScopeTarget, MockTransport>({
  id: 'polish.lint.issues',
  read: ({ item, transport }) => transport.listIssues(item.id, item.subpath),
  async readAll({ scope, transport }): Promise<ScopedReadResult<string, ScopeTarget>> {
    const merged = await transport.listIssuesAcrossScope(scope.map((item) => item.id))
    return {
      rows: merged.map((hit) => ({
        item: scope.find((s) => s.id === hit.path)!,
        scopeId: hit.path,
        row: hit.issue,
      })),
    }
  },
})

/** Let the immediate watch + its awaits settle. */
async function settle(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await nextTick()
    await Promise.resolve()
  }
}

afterEach(() => {
  setFanOutPolicy(null)
})

describe('scope identity', () => {
  test('signature separates id from subpath unambiguously', () => {
    expect(scopeSignature([{ id: 'a b' }])).not.toBe(scopeSignature([{ id: 'a', subpath: 'b' }]))
    expect(scopeSignature([])).toBe('')
    expect(scopeSignature([{ id: '/v' }])).toBe(
      scopeSignature([{ id: '/v', subpath: undefined } as unknown as ScopeTarget]),
    )
  })
})

describe('client-side fan-out', () => {
  test('one call per scope item; rows tagged and merged in scope order', async () => {
    const transport = mockTransport({ '/a': ['a1', 'a2'], '/b': ['b1'] })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }])

    const read = useScopedRead(listIssues, scope, { transport })
    await settle()

    expect(transport.recorded.calls).toEqual(['/a', '/b'])
    expect(read.rows.value.map((r) => r.row)).toEqual(['a1', 'a2', 'b1'])
    expect(read.rows.value.map((r) => r.scopeId)).toEqual(['/a', '/a', '/b'])
    expect(read.rows.value[0]!.item).toBe(scope.value[0]!)
    expect(read.byScope.value).toEqual({ '/a': ['a1', 'a2'], '/b': ['b1'] })
    expect(read.strategy.value).toBe('client')
    expect(read.callCount.value).toBe(2)
    expect(read.pending.value).toBe(false)
    expect(read.settled.value).toBe(true)
  })

  test('byScope groups under any id, also one that names an Object.prototype member', async () => {
    const ids = ['constructor', '__proto__', 'toString']
    const answers: Record<string, string[]> = Object.create(null)
    answers['constructor'] = ['c1', 'c2']
    answers['__proto__'] = ['p1']
    const scope = ref<ScopeTarget[]>(ids.map((id) => ({ id })))
    const read = useScopedRead(
      defineScopedCommand<string, ScopeTarget, MockTransport>({
        id: 'by-id',
        read: async ({ item }) => answers[item.id] ?? [],
      }),
      scope,
      { transport: mockTransport({}) },
    )
    await settle()
    expect(Object.entries(read.byScope.value)).toEqual([
      ['constructor', ['c1', 'c2']],
      ['__proto__', ['p1']],
    ])
    // An item with no rows has no group, whatever its id is.
    expect(read.byScope.value['toString']).toBeUndefined()
  })

  test('merge order follows the scope, not completion order', async () => {
    // '/a' is slow, '/b' is instant — '/a' must still come first.
    const transport = mockTransport({ '/a': { delayMs: 20, rows: ['a1'] }, '/b': ['b1'] })
    const read = useScopedRead(listIssues, ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }]), {
      transport,
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    await settle()

    expect(read.rows.value.map((r) => r.row)).toEqual(['a1', 'b1'])
  })

  test('a subpath entry reaches the command', async () => {
    const seen: Array<string | undefined> = []
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'probe',
      async read({ item }) {
        seen.push(item.subpath)
        return []
      },
    })
    useScopedRead(command, ref<ScopeTarget[]>([{ id: '/a', subpath: 'Journal' }, { id: '/b' }]), {
      transport: mockTransport({}),
    })
    await settle()

    expect(seen).toEqual(['Journal', undefined])
  })
})

describe('partial failure', () => {
  test('one unavailable vault does not blank the list', async () => {
    const transport = mockTransport({
      '/a': ['a1'],
      '/b': new Error('vault unavailable'),
      '/c': ['c1'],
    })
    const read = useScopedRead(
      listIssues,
      ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }, { id: '/c' }]),
      { transport },
    )
    await settle()

    expect(read.rows.value.map((r) => r.row)).toEqual(['a1', 'c1'])
    expect(read.failures.value).toHaveLength(1)
    expect(read.failures.value[0]!.scopeId).toBe('/b')
    expect(read.failures.value[0]!.error.message).toBe('vault unavailable')
    expect(read.partial.value).toBe(true)
    expect(read.failed.value).toBe(false)
    expect(read.settled.value).toBe(true)
  })

  test('every item failing is `failed`, not `partial`', async () => {
    const transport = mockTransport({ '/a': new Error('down'), '/b': new Error('down') })
    const read = useScopedRead(listIssues, ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }]), {
      transport,
    })
    await settle()

    expect(read.rows.value).toEqual([])
    expect(read.failures.value).toHaveLength(2)
    expect(read.failed.value).toBe(true)
    expect(read.partial.value).toBe(false)
  })

  test('a non-Error rejection still arrives as an Error', async () => {
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'throws-a-string',
      read: () => Promise.reject('nope'),
    })
    const read = useScopedRead(command, ref<ScopeTarget[]>([{ id: '/a' }]), {
      transport: mockTransport({}),
    })
    await settle()

    expect(read.failures.value[0]!.error).toBeInstanceOf(Error)
    expect(read.failures.value[0]!.error.message).toBe('nope')
  })

  test('failures clear on the next successful run', async () => {
    let failing = true
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'flaky',
      async read() {
        if (failing) throw new Error('down')
        return ['ok']
      },
    })
    const read = useScopedRead(command, ref<ScopeTarget[]>([{ id: '/a' }]), {
      transport: mockTransport({}),
    })
    await settle()
    expect(read.failures.value).toHaveLength(1)

    failing = false
    await read.refresh()
    expect(read.failures.value).toEqual([])
    expect(read.rows.value.map((r) => r.row)).toEqual(['ok'])
  })
})

describe('staleness', () => {
  test('a slow run that resolves after the scope changed writes nothing', async () => {
    const transport = mockTransport({
      '/slow': { delayMs: 40, rows: ['stale'] },
      '/fast': ['fresh'],
    })
    const scope = ref<ScopeTarget[]>([{ id: '/slow' }])
    const read = useScopedRead(listIssues, scope, { transport })

    // Swap the scope while the first read is still in flight.
    await nextTick()
    scope.value = [{ id: '/fast' }]
    await settle()

    expect(read.rows.value.map((r) => r.row)).toEqual(['fresh'])

    // Now let the abandoned run resolve; it must not overwrite the fresh rows.
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(read.rows.value.map((r) => r.row)).toEqual(['fresh'])
    expect(read.callCount.value).toBe(1)
  })

  test('the abandoned run is aborted, so a cooperative command can bail', async () => {
    const aborted: boolean[] = []
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'aborts',
      async read({ signal }) {
        await new Promise((resolve) => setTimeout(resolve, 30))
        aborted.push(signal.aborted)
        return []
      },
    })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    useScopedRead(command, scope, { transport: mockTransport({}) })

    await nextTick()
    scope.value = [{ id: '/b' }]
    await new Promise((resolve) => setTimeout(resolve, 80))

    expect(aborted[0]).toBe(true)
    expect(aborted[1]).toBe(false)
  })

  test('with immediate: false, a run that resolves after the scope changed writes nothing', async () => {
    const transport = mockTransport({ '/slow': { delayMs: 20, rows: ['stale'] } })
    const scope = ref<ScopeTarget[]>([{ id: '/slow' }])
    const read = useScopedRead(listIssues, scope, { transport, immediate: false })

    const abandoned = read.refresh()
    scope.value = [{ id: '/other' }]
    await nextTick()
    // Nothing reads the new scope until the next refresh().
    expect(read.pending.value).toBe(false)

    await abandoned
    expect(read.rows.value).toEqual([])
    expect(read.settled.value).toBe(false)
  })

  test('with immediate: false, refresh() in the tick that changes the scope reads the new one', async () => {
    const transport = mockTransport({ '/a': ['a1'], '/b': ['b1'] })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    const read = useScopedRead(listIssues, scope, { transport, immediate: false })
    await read.refresh()

    scope.value = [{ id: '/b' }]
    const reading = read.refresh()
    await nextTick()
    // The old scope's run no longer counts, and the new one is still out.
    expect(read.pending.value || read.settled.value).toBe(true)
    await reading
    expect(read.rows.value.map((r) => r.row)).toEqual(['b1'])
    expect(read.settled.value).toBe(true)
    expect(transport.recorded.calls).toEqual(['/a', '/b'])

    // An empty scope settles inside refresh(), before the watcher runs.
    scope.value = []
    await read.refresh()
    await nextTick()
    expect(read.rows.value).toEqual([])
    expect(read.settled.value).toBe(true)
  })

  test('with immediate: false, `settled` is false while the first read of a new scope is out', async () => {
    const transport = mockTransport({ '/a': ['a1'], '/b': { delayMs: 20, rows: ['b1'] } })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    const read = useScopedRead(listIssues, scope, { transport, immediate: false })
    await read.refresh()
    scope.value = [{ id: '/b' }]
    const reading = read.refresh()
    await settle()
    expect(read.pending.value).toBe(true)
    expect(read.settled.value).toBe(false)
    await reading
    expect(read.settled.value).toBe(true)
  })

  test('cancel() abandons the run in flight and leaves the last settled state', async () => {
    const transport = mockTransport({ '/a': { delayMs: 30, rows: ['late'] } })
    const read = useScopedRead(listIssues, ref<ScopeTarget[]>([{ id: '/a' }]), { transport })
    await nextTick()
    read.cancel()
    expect(read.pending.value).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(read.rows.value).toEqual([])
  })

  test('unmounting the consumer stops the watch and cancels', async () => {
    const transport = mockTransport({ '/a': ['a1'] })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    const scopeHandle = effectScope()
    const read = scopeHandle.run(() => useScopedRead(listIssues, scope, { transport }))!
    await settle()
    expect(transport.recorded.calls).toEqual(['/a'])

    scopeHandle.stop()
    scope.value = [{ id: '/b' }]
    await settle()

    // No second read was issued after disposal.
    expect(transport.recorded.calls).toEqual(['/a'])
    expect(read.rows.value.map((r) => r.row)).toEqual(['a1'])
  })
})

describe('empty scope', () => {
  test('reads nothing: zero calls, zero rows, settled', async () => {
    const transport = mockTransport({ '/a': ['a1'] })
    const read = useScopedRead(listIssues, ref<ScopeTarget[]>([]), { transport })
    await settle()

    expect(transport.recorded.calls).toEqual([])
    expect(read.rows.value).toEqual([])
    expect(read.failures.value).toEqual([])
    expect(read.callCount.value).toBe(0)
    expect(read.pending.value).toBe(false)
    expect(read.settled.value).toBe(true)
    expect(read.partial.value).toBe(false)
    expect(read.failed.value).toBe(false)
  })

  test('emptying a populated scope clears the rows', async () => {
    const transport = mockTransport({ '/a': ['a1'] })
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    const read = useScopedRead(listIssues, scope, { transport })
    await settle()
    expect(read.rows.value).toHaveLength(1)

    scope.value = []
    await settle()
    expect(read.rows.value).toEqual([])
    expect(transport.recorded.calls).toEqual(['/a'])
  })
})

describe('graduation is invisible to the view', () => {
  test('the same call site, the same rows, one call instead of N', async () => {
    const rowsOf = (
      read: ReturnType<typeof useScopedRead<string, ScopeTarget>>,
    ): Array<[string, string]> => read.rows.value.map((r) => [r.scopeId, r.row])

    const scope = ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }])
    const table = { '/a': ['a1', 'a2'], '/b': ['b1'] }

    const clientTransport = mockTransport(table)
    const clientRead = useScopedRead(listIssues, scope, { transport: clientTransport })
    await settle()

    const platformTransport = mockTransport(table)
    // Identical call site — only the command descriptor grew a `readAll`.
    const platformRead = useScopedRead(listIssuesGraduated, scope, {
      transport: platformTransport,
    })
    await settle()

    expect(rowsOf(platformRead)).toEqual(rowsOf(clientRead))
    expect(clientRead.strategy.value).toBe('client')
    expect(platformRead.strategy.value).toBe('platform')
    expect(clientRead.callCount.value).toBe(2)
    expect(platformRead.callCount.value).toBe(1)
    expect(platformTransport.recorded.calls).toEqual(['ALL(/a,/b)'])
  })

  test('a whole-scope failure is recorded against every item, like a total client failure', async () => {
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'graduated-but-down',
      read: () => Promise.resolve([]),
      readAll: () => Promise.reject(new Error('backend down')),
    })
    const read = useScopedRead(command, ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }]), {
      transport: mockTransport({}),
    })
    await settle()

    expect(read.failures.value.map((f) => f.scopeId)).toEqual(['/a', '/b'])
    expect(read.failed.value).toBe(true)
    expect(read.rows.value).toEqual([])
  })

  test('a graduated command reports platform-side partial failure per item', async () => {
    const command = defineScopedCommand<string, ScopeTarget, MockTransport>({
      id: 'graduated-partial',
      read: () => Promise.resolve([]),
      async readAll({ scope }) {
        return {
          rows: [{ item: scope[0]!, scopeId: scope[0]!.id, row: 'a1' }],
          failures: [{ item: scope[1]!, scopeId: scope[1]!.id, error: new Error('offline') }],
        }
      },
    })
    const read = useScopedRead(command, ref<ScopeTarget[]>([{ id: '/a' }, { id: '/b' }]), {
      transport: mockTransport({}),
    })
    await settle()

    expect(read.partial.value).toBe(true)
    expect(read.failed.value).toBe(false)
    expect(read.rows.value.map((r) => r.row)).toEqual(['a1'])
  })
})

describe('strategy resolution', () => {
  test('default: platform when the command has readAll, else client', () => {
    expect(resolveFanOutStrategy(listIssues)).toBe('client')
    expect(resolveFanOutStrategy(listIssuesGraduated)).toBe('platform')
  })

  test('a command may pin itself back to client while it is being proven', () => {
    expect(resolveFanOutStrategy({ ...listIssuesGraduated, strategy: 'client' })).toBe('client')
  })

  test('pinning platform on a command that cannot do it falls back rather than failing', () => {
    expect(resolveFanOutStrategy({ ...listIssues, strategy: 'platform' })).toBe('client')
  })

  test('the app-level policy wins, and is how a graduation gets rolled back', async () => {
    setFanOutPolicy((id) => (id === 'polish.lint.issues' ? 'client' : undefined))
    expect(resolveFanOutStrategy(listIssuesGraduated)).toBe('client')

    const transport = mockTransport({ '/a': ['a1'] })
    const read = useScopedRead(listIssuesGraduated, ref<ScopeTarget[]>([{ id: '/a' }]), {
      transport,
    })
    await settle()
    expect(read.strategy.value).toBe('client')
    expect(transport.recorded.calls).toEqual(['/a'])
  })

  test('the policy sees what the command can actually do', () => {
    const seen: Array<{ id: string; platform: boolean }> = []
    setFanOutPolicy((id, available) => {
      seen.push({ id, platform: available.platform })
      return undefined
    })
    resolveFanOutStrategy(listIssues)
    resolveFanOutStrategy(listIssuesGraduated)
    expect(seen).toEqual([
      { id: 'polish.lint.issues', platform: false },
      { id: 'polish.lint.issues', platform: true },
    ])
  })
})

describe('transport injection', () => {
  test('swapping the injected transport changes the results with no command change', async () => {
    const scope = ref<ScopeTarget[]>([{ id: '/a' }])
    const real = useScopedRead(listIssues, scope, { transport: mockTransport({ '/a': ['real'] }) })
    const fake = useScopedRead(listIssues, scope, { transport: mockTransport({ '/a': ['fake'] }) })
    await settle()

    expect(real.rows.value.map((r) => r.row)).toEqual(['real'])
    expect(fake.rows.value.map((r) => r.row)).toEqual(['fake'])
  })

  test('immediate:false defers the first read to refresh()', async () => {
    const transport = mockTransport({ '/a': ['a1'] })
    const read = useScopedRead(listIssues, ref<ScopeTarget[]>([{ id: '/a' }]), {
      transport,
      immediate: false,
    })
    await settle()
    expect(transport.recorded.calls).toEqual([])
    expect(read.settled.value).toBe(false)

    await read.refresh()
    expect(transport.recorded.calls).toEqual(['/a'])
    expect(read.rows.value.map((r) => r.row)).toEqual(['a1'])
  })

  test('a plain getter works as the scope source', async () => {
    const transport = mockTransport({ '/a': ['a1'] })
    const items: ScopeTarget[] = [{ id: '/a' }]
    const read = useScopedRead(listIssues, () => items, { transport })
    await settle()
    expect(read.rows.value.map((r) => r.row)).toEqual(['a1'])
  })
})
