import { describe, expect, it } from 'vitest'
import type { Instance } from '@osdlc/system-model-contract'
import { combineInstances } from './support/combine.ts'
import { createInstanceQuery } from './support/query.ts'
import { crossRepoView, packagesIndex, packageView, summaryView } from '../src/models/index.ts'

const part = (repo: string, nodes: Instance['nodes'], edges: Instance['edges']): Instance => ({
  schema: 'system-model-instance/0',
  root: `/w/${repo}`,
  revision: 'r',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [],
  nodes: [
    { id: `repo:gh/${repo}`, kind: 'repo', label: repo, dir: '', props: { revision: 'r' } },
    ...nodes,
  ],
  edges,
})
const pkg = (repo: string, name: string, dir: string) => ({
  id: `pkg:npm/${name}`,
  kind: 'package',
  label: name,
  parent: `repo:gh/${repo}`,
  dir,
  props: {},
})
const q = createInstanceQuery(
  combineInstances([
    part('lib', [pkg('lib', 'core', 'core')], []),
    part(
      'app',
      [pkg('app', 'app', ''), { id: 'pkg:npm/core', kind: 'library', label: 'core', props: {} }],
      [
        {
          from: 'pkg:npm/app',
          to: 'pkg:npm/core',
          rel: 'depends_on',
          props: { scope: 'dependencies', range: '^1' },
          evidence: [],
        },
      ],
    ),
    part('mono', [pkg('mono', 'core', 'packages/core')], []),
  ]),
)

describe('cross-repo views', () => {
  it('crossRepoView links repos through library identities and lists mirrors', async () => {
    const v = await crossRepoView(q)
    expect(v.links.map((l) => [l.from.label, l.to.label, l.count])).toEqual([
      ['app', 'lib', 1],
      ['app', 'mono', 1],
    ])
    expect(v.dependencies[0]).toMatchObject({
      from: { label: 'app' },
      identity: { id: 'pkg:npm/core' },
      range: '^1',
    })
    expect(v.mirrors.map((m) => [m.basis, m.sources.map((s) => s.repo)])).toEqual([
      ['consumed', ['repo:gh/lib', 'repo:gh/mono']],
    ])
  })

  it('packageView shows the published identity, its mirrors and its users elsewhere', async () => {
    const v = (await packageView(q, 'pkg:npm/core?repo=gh/lib'))!
    expect(v.repo?.label).toBe('lib')
    expect(v.publishedAs?.id).toBe('pkg:npm/core')
    expect(v.mirrors.map((m) => m.id)).toEqual(['pkg:npm/core?repo=gh/mono'])
    expect(v.usedByElsewhere.map((u) => [u.source.label, u.range])).toEqual([['app', '^1']])
  })

  it('packagesIndex and summaryView group by repo', async () => {
    expect((await packagesIndex(q)).areas.map((a) => [a.repo?.label, a.area])).toEqual([
      ['app', '(root)'],
      ['lib', 'core'],
      ['mono', 'packages/core'],
    ])
    expect((await summaryView(q)).repos.map((r) => [r.ref.label, r.packages])).toEqual([
      ['lib', 1],
      ['app', 1],
      ['mono', 1],
    ])
  })
})

describe('neighbourhoodGraph', () => {
  it('shows users of the published identity from other repos as crossing', async () => {
    const { neighbourhoodGraph } = await import('../src/models/graph.ts')
    const g = (await neighbourhoodGraph(q, 'pkg:npm/core?repo=gh/lib'))!
    expect(g.nodes.map((n) => [n.id, n.side])).toContainEqual(['pkg:npm/app?repo=gh/app', 'in'])
    const e = g.edges.find((x) => x.source === 'pkg:npm/app?repo=gh/app')!
    expect([e.target, e.rel, e.crossRepo]).toEqual(['pkg:npm/core', 'depends_on', true])
    expect(g.edges.find((x) => x.rel === 'alias_of')?.crossRepo).toBeUndefined()
  })

  it('folds neighbours past the limit into one node', async () => {
    const { neighbourhoodGraph } = await import('../src/models/graph.ts')
    const g = (await neighbourhoodGraph(q, 'pkg:npm/core', { limit: 0 }))!
    expect(g.nodes.filter((n) => n.kind === 'more').map((n) => n.label)).toEqual([
      '+1 more',
      '+2 more',
    ])
  })
})
