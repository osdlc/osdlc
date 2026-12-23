import { describe, expect, it, vi } from 'vitest'
import { SHARD_PATHS, type Instance } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import { createModelHandler } from '../src/server/handler.ts'

const inst: Instance = {
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'r1',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [],
  nodes: [
    { id: 'repo:r', kind: 'repo', label: 'r', dir: '', props: {} },
    {
      id: 'pkg:npm/a',
      kind: 'package',
      label: 'a',
      parent: 'repo:r',
      dir: 'packages/a',
      props: { repo: 'repo:r' },
    },
    {
      id: 'pkg:npm/b',
      kind: 'package',
      label: 'b',
      parent: 'repo:r',
      dir: 'packages/b',
      props: { repo: 'repo:r' },
    },
  ],
  edges: [
    {
      from: 'pkg:npm/a',
      to: 'pkg:npm/b',
      rel: 'depends_on',
      props: { scope: 'prod', range: '*' },
      evidence: [],
    },
  ],
}

describe('createModelHandler', () => {
  const h = createModelHandler(createInstanceQuery(inst), {
    levels: [{ id: 'dir:packages', label: 'packages', repo: 'repo:r', dir: 'packages' }],
  })

  it('answers node shards with every edge touching the node', async () => {
    const s = (await h(SHARD_PATHS.node('pkg:npm/b'))) as { in: unknown[]; out: unknown[] }
    expect([s.in.length, s.out.length]).toEqual([1, 0])
  })

  it('answers computed views: a package entity, a level rollup', async () => {
    expect(await h(SHARD_PATHS.entity('pkg:npm/a'))).toMatchObject({
      dependsOn: [{ target: { id: 'pkg:npm/b' } }],
    })
    expect(await h(SHARD_PATHS.level('dir:packages'))).toMatchObject({
      packages: 2,
      tasks: { total: 0 },
    })
  })

  it('answers null for a known element with no entity view, undefined for unknown paths', async () => {
    expect(await h(SHARD_PATHS.entity('repo:r'))).toBeNull()
    expect(await h(SHARD_PATHS.entity('nope'))).toBeUndefined()
    expect(await h(SHARD_PATHS.level('nope'))).toBeUndefined()
    expect(await h('nonsense/x.json')).toBeUndefined()
  })

  it('answers meta.json and links.json with a leading slash', async () => {
    expect(await h(`/${SHARD_PATHS.meta}`)).toEqual(await h(SHARD_PATHS.meta))
    expect(await h(`/${SHARD_PATHS.links}`)).toEqual({})
  })

  it('does not keep unknown paths, and retries a failed one', async () => {
    let fail = true
    const q = createInstanceQuery(inst)
    const counted = createModelHandler({
      ...q,
      nodes: async (f) => {
        if (fail) throw new Error('boom')
        return q.nodes(f)
      },
    })
    const path = SHARD_PATHS.kind('package')
    await expect(counted(path)).rejects.toThrow('boom')
    fail = false
    expect(await counted(path)).toHaveLength(2)
    const del = vi.spyOn(Map.prototype, 'delete')
    await counted('x/1.json')
    await new Promise((r) => setTimeout(r))
    expect(del).toHaveBeenCalledWith('x/1.json')
    del.mockRestore()
  })

  it('keeps one entry per route, not per spelling, and none for unknown kinds or extra segments', async () => {
    const del = vi.spyOn(Map.prototype, 'delete')
    expect(await h('kind/x1.json')).toEqual([])
    expect(await h('view/cross-repo.json/1')).toBeUndefined()
    expect(await h('///links.json')).toBe(await h('links.json'))
    await new Promise((r) => setTimeout(r))
    expect(del).toHaveBeenCalledWith('kind/x1.json')
    expect(del).toHaveBeenCalledWith('view/cross-repo.json/1')
    expect(del).not.toHaveBeenCalledWith('links.json')
    del.mockRestore()
  })

  it('answers only the canonical spelling of a path', async () => {
    expect(await h('kind/package.json')).toBeDefined()
    expect(await h('kind/%70ackage.json')).toBeUndefined()
    expect(await h('kind/%.json')).toBeUndefined()
    expect(await h('kind/package')).toBeUndefined()
    expect(await h(SHARD_PATHS.node('pkg:npm/b').replace(/\.json$/, ''))).toBeUndefined()
  })

  it('retries node paths after the id lookup fails once', async () => {
    const q = createInstanceQuery(inst)
    let fail = true
    const flaky = createModelHandler({
      ...q,
      nodes: async (f) => {
        if (fail) {
          fail = false
          throw new Error('down')
        }
        return q.nodes(f)
      },
    })
    const path = SHARD_PATHS.node('pkg:npm/b')
    await expect(flaky(path)).rejects.toThrow('down')
    expect(await flaky(path)).toMatchObject({ node: { id: 'pkg:npm/b' } })
  })
})
