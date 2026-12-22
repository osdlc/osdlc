// A small instance that the examples read: one repo, three packages, a library and a tool.
import type { Instance } from '@osdlc/system-model-contract'

const evidence = [{ kind: 'manifest', tier: 1, source: 'package.json', found: 'dependency' }]

const loc = (logic: number) => ({
  files: 1,
  logic,
  boilerplate: 0,
  comment: 0,
  doc: 0,
  blank: 0,
  byLanguage: [{ language: 'TypeScript', logic }],
  byRole: [],
})

export const instance: Instance = {
  schema: 'system-model-instance/0',
  root: '/work/monorepo',
  revision: 'r1',
  producedAt: '2026-01-01T00:00:00Z',
  producers: [],
  nodes: [
    { id: 'repo:github.com/acme/monorepo', kind: 'repo', label: 'monorepo', dir: '', props: {} },
    {
      id: 'pkg:npm/app',
      kind: 'package',
      label: 'app',
      parent: 'repo:github.com/acme/monorepo',
      dir: 'packages/app',
      props: { ecosystem: 'node', loc: { own: loc(40), total: loc(40) } },
    },
    {
      id: 'pkg:npm/core',
      kind: 'package',
      label: 'core',
      parent: 'repo:github.com/acme/monorepo',
      dir: 'packages/core',
      props: { ecosystem: 'node', loc: { own: loc(60), total: loc(60) } },
    },
    {
      id: 'module:packages/core/src/index.ts',
      kind: 'module',
      label: 'index.ts',
      parent: 'pkg:npm/core',
      props: {
        path: 'packages/core/src/index.ts',
        language: 'TypeScript',
        role: 'source',
        logic: 60,
        lines: 70,
      },
    },
    { id: 'pkg:npm/vue', kind: 'library', label: 'vue', props: { ecosystem: 'node' } },
    { id: 'tool:pnpm', kind: 'tool', label: 'pnpm', props: { roles: ['packageManager'] } },
  ],
  edges: [
    {
      from: 'repo:github.com/acme/monorepo',
      to: 'pkg:npm/app',
      rel: 'contains',
      evidence: [],
    },
    {
      from: 'repo:github.com/acme/monorepo',
      to: 'pkg:npm/core',
      rel: 'contains',
      evidence: [],
    },
    {
      from: 'pkg:npm/app',
      to: 'pkg:npm/core',
      rel: 'depends_on',
      props: { scope: 'dependencies', range: 'workspace:^' },
      evidence,
    },
    {
      from: 'pkg:npm/app',
      to: 'pkg:npm/vue',
      rel: 'depends_on',
      props: { scope: 'dependencies', range: '^3.5.0' },
      evidence,
    },
    { from: 'pkg:npm/app', to: 'tool:pnpm', rel: 'uses_tool', props: { roles: [] }, evidence },
  ],
}
