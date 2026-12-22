import {
  defineScopedCommand,
  resolveFanOutStrategy,
  scopeSignature,
  setFanOutPolicy,
  useScopedRead,
  type ScopeTarget,
} from '@osdlc/node-tree-vue'
import { afterEach, expect, test } from 'vitest'
import { nextTick } from 'vue'

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

// One command, read once per scope item. The transport is whatever the host injects.
const listNotes = defineScopedCommand<string, ScopeTarget, Record<string, string[] | Error>>({
  id: 'example.listNotes',
  async read({ item, transport }) {
    const answer = transport[item.id]
    if (answer instanceof Error) throw answer
    return answer ?? []
  },
})

afterEach(() => setFanOutPolicy(null))

test('useScopedRead merges rows in scope order and keeps going when one item fails', async () => {
  const read = useScopedRead(listNotes, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], {
    transport: { a: ['a1'], b: new Error('b is down'), c: ['c1'] },
  })
  await settle()

  expect(read.rows.value.map((r) => r.row)).toEqual(['a1', 'c1'])
  expect(read.failures.value.map((f) => f.scopeId)).toEqual(['b'])
  expect(read.partial.value).toBe(true)
})

test('scopeSignature changes when the scope does, and not when it is re-created', () => {
  expect(scopeSignature([{ id: 'a' }, { id: 'b' }])).toBe(
    scopeSignature([{ id: 'a' }, { id: 'b' }]),
  )
  expect(scopeSignature([{ id: 'a' }, { id: 'b' }])).not.toBe(
    scopeSignature([{ id: 'b' }, { id: 'a' }]),
  )
})

test('resolveFanOutStrategy picks client or platform, and a policy can override the command', () => {
  const graduated = defineScopedCommand<string, ScopeTarget, null>({
    id: 'example.graduated',
    read: async () => [],
    readAll: async () => ({ rows: [] }),
  })
  expect(resolveFanOutStrategy(listNotes)).toBe('client')
  expect(resolveFanOutStrategy(graduated)).toBe('platform')

  // The policy is global to the page: set it once, at start-up.
  setFanOutPolicy((id) => (id === 'example.graduated' ? 'client' : undefined))
  expect(resolveFanOutStrategy(graduated)).toBe('client')
})
