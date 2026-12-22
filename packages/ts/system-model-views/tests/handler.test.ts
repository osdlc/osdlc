import { describe, expect, it } from 'vitest'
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
})
