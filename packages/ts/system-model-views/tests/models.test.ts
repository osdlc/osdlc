import { describe, expect, it } from 'vitest'
import type { Instance, OnDemandResolver } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import {
  librariesView,
  packagesIndex,
  packageView,
  summaryView,
  toolsView,
} from '../src/models/index.ts'

const ev = [{ kind: 'manifest', tier: 1, source: 'package.json', found: 'x' }]
const inst: Instance = {
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'r1',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [{ id: 'manifest-graph', kinds: ['package'], rels: ['depends_on'], ran: true, ms: 1 }],
  nodes: [
    { id: 'repo:r', kind: 'repo', label: 'r', dir: '', props: {} },
    {
      id: 'pkg:npm/a',
      kind: 'package',
      label: 'a',
      parent: 'repo:r',
      dir: 'packages/a',
      aspects: [{ id: 'lang:typescript', evidence: ev }],
      props: { ecosystem: 'node', description: 'A.' },
    },
    {
      id: 'pkg:npm/b',
      kind: 'package',
      label: 'b',
      parent: 'repo:r',
      dir: 'packages/b',
      props: { ecosystem: 'node' },
    },
    { id: 'pkg:npm/vue', kind: 'library', label: 'vue', props: { ecosystem: 'node' } },
    { id: 'tool:bun', kind: 'tool', label: 'bun', props: { roles: ['packageManager', 'runner'] } },
    { id: 'tool:moon', kind: 'tool', label: 'moon', props: { roles: ['runner'] } },
  ],
  edges: [
    { from: 'repo:r', to: 'pkg:npm/a', rel: 'contains', evidence: [] },
    { from: 'repo:r', to: 'pkg:npm/b', rel: 'contains', evidence: [] },
    {
      from: 'pkg:npm/a',
      to: 'pkg:npm/b',
      rel: 'depends_on',
      props: { scope: 'dependencies', range: 'workspace:*' },
      evidence: ev,
    },
    {
      from: 'pkg:npm/a',
      to: 'pkg:npm/vue',
      rel: 'depends_on',
      props: { scope: 'dependencies', range: '^3.5.0' },
      evidence: ev,
    },
    {
      from: 'pkg:npm/b',
      to: 'pkg:npm/vue',
      rel: 'depends_on',
      props: { scope: 'peerDependencies', range: '^3.0.0' },
      evidence: ev,
    },
    {
      from: 'pkg:npm/a',
      to: 'tool:bun',
      rel: 'uses_tool',
      props: { roles: ['runner'] },
      evidence: ev,
    },
  ],
}
const tasks: OnDemandResolver = {
  kind: 'task',
  rels: ['defines', 'targets', 'requires'],
  resolve: async () => ({
    nodes: [
      {
        id: 'task:a:build',
        kind: 'task',
        label: 'build',
        props: { runner: 'bun', detail: 'vite build' },
      },
      {
        id: 'task:a:test',
        kind: 'task',
        label: 'test',
        props: { runner: 'bun', detail: 'vitest' },
      },
    ],
    edges: [
      { from: 'tool:bun', to: 'task:a:build', rel: 'defines', evidence: [] },
      { from: 'tool:bun', to: 'task:a:test', rel: 'defines', evidence: [] },
      { from: 'task:a:build', to: 'pkg:npm/a', rel: 'targets', evidence: [] },
      { from: 'task:a:test', to: 'pkg:npm/a', rel: 'targets', evidence: [] },
      { from: 'task:a:test', to: 'task:a:build', rel: 'requires', evidence: [] },
    ],
    skipped: ['moon'],
  }),
}
const q = () => createInstanceQuery(inst, [tasks])

describe('view models', () => {
  it('packageView splits packages from libraries and resolves tasks', async () => {
    const v = (await packageView(q(), 'pkg:npm/a'))!
    expect(v.parent).toEqual({ id: 'repo:r', kind: 'repo', label: 'r' })
    expect(v.dependsOn.map((d) => d.target.label)).toEqual(['b'])
    expect(v.libraries).toEqual([
      {
        target: { id: 'pkg:npm/vue', kind: 'library', label: 'vue' },
        scope: 'dependencies',
        range: '^3.5.0',
      },
    ])
    expect(v.tools.map((t) => t.tool.label)).toEqual(['bun'])
    expect(v.tasks.map((t) => [t.task.label, t.runs, t.requires.map((r) => r.label)])).toEqual([
      ['build', 'vite build', []],
      ['test', 'vitest', ['build']],
    ])
    expect((await packageView(q(), 'pkg:npm/b'))!.usedBy.map((u) => u.source.label)).toEqual(['a'])
    expect(await packageView(q(), 'pkg:npm/missing')).toBeUndefined()
  })

  it('packagesIndex groups by area and counts', async () => {
    const ix = await packagesIndex(q())
    expect(ix.areas.map((a) => a.area)).toEqual(['packages/a', 'packages/b'])
    expect(ix.areas[0]!.rows[0]).toMatchObject({ deps: 1, libraries: 1, tasks: 2, tools: ['bun'] })
  })

  it('librariesView flags inconsistent ranges', async () => {
    const lv = await librariesView(q())
    expect(lv.ecosystems[0]!.rows[0]).toMatchObject({ ranges: ['^3.5.0', '^3.0.0'] })
    expect(lv.ecosystems[0]!.rows[0]!.usedBy.map((r) => r.label)).toEqual(['a', 'b'])
  })

  it('toolsView reports skipped runners instead of a zero count', async () => {
    const tv = await toolsView(q())
    expect(tv.rows.map((r) => [r.ref.label, r.tasks])).toEqual([
      ['bun', 2],
      ['moon', undefined],
    ])
  })

  it('summaryView labels each kind with the registry materialization', async () => {
    const sv = await summaryView(q())
    const m = Object.fromEntries(sv.kinds.map((k) => [k.kind, k.materialization]))
    expect(m).toMatchObject({ package: 'snapshot', task: 'on_demand' })
  })
})
