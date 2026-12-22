// Test support: a small model, a query over it, and a details client that computes from it.
import type { DetailsClient, ModuleCell } from '@osdlc/system-model-views'
import { levelView, moduleTree, packageView } from '@osdlc/system-model-views'
import type { Edge, Node, SystemModelQuery } from '@osdlc/system-model-contract'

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

export const nodes: Node[] = [
  { id: 'repo:r', kind: 'repo', label: 'r', dir: '', props: {} },
  {
    id: 'pkg:npm/app',
    kind: 'package',
    label: 'app',
    parent: 'repo:r',
    dir: 'app',
    props: { loc: { own: loc(30), total: loc(30) } },
  },
  {
    id: 'module:app/src/main.ts',
    kind: 'module',
    label: 'main.ts',
    parent: 'pkg:npm/app',
    props: {
      path: 'app/src/main.ts',
      language: 'TypeScript',
      role: 'source',
      logic: 30,
      lines: 30,
    },
  },
  { id: 'pkg:npm/vue', kind: 'library', label: 'vue', props: { ecosystem: 'node' } },
]

export const edges: Edge[] = [
  { from: 'repo:r', to: 'pkg:npm/app', rel: 'contains', evidence: [] },
  {
    from: 'pkg:npm/app',
    to: 'pkg:npm/vue',
    rel: 'depends_on',
    props: { scope: 'dependencies', range: '^3.5.0' },
    evidence: [],
  },
]

export const query: SystemModelQuery = {
  meta: async () => ({
    schema: 'system-model-instance/0',
    root: '/r',
    revision: 'r1',
    producedAt: '2026-01-01T00:00:00Z',
    producers: [],
    onDemand: [],
  }),
  node: async (id) => nodes.find((n) => n.id === id),
  nodes: async (f = {}) =>
    nodes.filter(
      (n) =>
        (f.kind === undefined || n.kind === f.kind) &&
        (f.parent === undefined || n.parent === f.parent),
    ),
  edges: async (f = {}) =>
    edges.filter(
      (e) =>
        (f.from === undefined || e.from === f.from) &&
        (f.to === undefined || e.to === f.to) &&
        (f.rel === undefined || e.rel === f.rel),
    ),
}

export const client: DetailsClient = {
  entity: async (id) => packageView(query, id),
  level: async (id) =>
    levelView(query, { id, label: id, dir: id === 'repo:r' ? '' : 'app', repo: 'repo:r' }),
}

export const tree = async (): Promise<ModuleCell> => (await moduleTree(query, 'pkg:npm/app'))!
