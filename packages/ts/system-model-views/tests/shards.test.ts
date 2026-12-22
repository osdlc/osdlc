import { afterEach, describe, expect, it, vi } from 'vitest'
import { SHARD_PATHS } from '@osdlc/system-model-contract'
import { createDetailsClient, createShardQuery, loadLinks, loadView } from '../src/index.ts'

afterEach(() => vi.unstubAllGlobals())

describe('createShardQuery', () => {
  const shards: Record<string, unknown> = {
    [SHARD_PATHS.kind('package')]: [
      { id: 'a', kind: 'package', label: 'a', parent: 'r', props: {} },
      { id: 'b', kind: 'package', label: 'b', props: {} },
    ],
    [SHARD_PATHS.node('a')]: {
      node: { id: 'a', kind: 'package', label: 'a', props: {} },
      in: [{ from: 'b', to: 'a', rel: 'depends_on', evidence: [] }],
      out: [{ from: 'a', to: 'c', rel: 'depends_on', evidence: [] }],
    },
  }
  const asked: string[] = []
  const q = createShardQuery('http://host/api', async (url) => {
    asked.push(url)
    return shards[url.replace('http://host/api/', '')]
  })

  it('reads one kind and filters by parent', async () => {
    expect((await q.nodes({ kind: 'package', parent: 'r' })).map((n) => n.id)).toEqual(['a'])
    await expect(q.nodes()).rejects.toThrow('needs a kind')
  })

  it('reads a node shard once and answers edges from its side', async () => {
    expect((await q.edges({ from: 'a' })).map((e) => e.to)).toEqual(['c'])
    expect((await q.edges({ to: 'a' })).map((e) => e.from)).toEqual(['b'])
    expect(await q.edges({ from: 'a', rel: 'other' })).toEqual([])
    expect(await q.node('missing')).toBeUndefined()
    expect(asked.filter((u) => u.includes(SHARD_PATHS.node('a')))).toHaveLength(1)
    await expect(q.edges()).rejects.toThrow('needs from or to')
  })
})

describe('a failed request', () => {
  it('is fetched again by the next call', async () => {
    let calls = 0
    const q = createShardQuery('http://host/api', async () => {
      if (++calls === 1) throw new Error('500')
      return { node: { id: 'a', kind: 'package', label: 'a', props: {} }, in: [], out: [] }
    })
    await expect(q.node('a')).rejects.toThrow('500')
    expect((await q.node('a'))?.id).toBe('a')
    expect(calls).toBe(2)
  })
})

describe('the default fetch', () => {
  const answer = (status: number, body: string) =>
    vi.stubGlobal('fetch', async () => new Response(body, { status }))

  it('parses JSON, treats 404 as absent and an empty body as null (entity: undefined)', async () => {
    answer(200, '{"x":"/p"}')
    expect(await loadLinks('http://host')).toEqual({ x: '/p' })
    answer(404, '')
    expect(await loadView('http://host', 'v')).toBeUndefined()
    answer(200, '')
    expect(await createDetailsClient('http://host').entity('a')).toBeUndefined()
  })

  it('throws on another failure', async () => {
    answer(500, '')
    await expect(loadView('http://host/', 'v')).rejects.toThrow('500')
  })
})
