import { describe, expect, it } from 'vitest'
import type { Edge, Instance, Node } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import { packageView } from '../src/models/index.ts'

const node = (id: string, kind: string, dir?: string, props: Node['props'] = {}): Node => ({
  id,
  kind,
  label: id.replace(/^pkg:npm\//, ''),
  ...(kind === 'package' ? { parent: 'repo:r' } : {}),
  ...(dir !== undefined ? { dir } : {}),
  props,
})
const edge = (from: string, to: string, rel: string, props: Edge['props'] = {}): Edge => ({
  from,
  to,
  rel,
  props,
  evidence: [],
})
const inst: Instance = {
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'x',
  producedAt: '',
  producers: [],
  nodes: [
    node('repo:r', 'repo', '', { codeIndex: { file: 'r.sqlite', calls: 12 } }),
    node('pkg:npm/root', 'package', ''),
    node('pkg:npm/app', 'package', 'packages/app'),
    node('pkg:npm/lib', 'package', 'packages/lib'),
    ...['zod', 'vitest', 'mdast', '@types/mdast', 'left-pad', 'chalk'].map((l) =>
      node(`pkg:npm/${l}`, 'library'),
    ),
  ],
  edges: [
    edge('pkg:npm/app', 'pkg:npm/zod', 'depends_on', { scope: 'prod' }),
    edge('pkg:npm/app', 'pkg:npm/@types/mdast', 'depends_on', { scope: 'dev' }),
    edge('pkg:npm/app', 'pkg:npm/left-pad', 'depends_on', { scope: 'prod' }),
    edge('pkg:npm/root', 'pkg:npm/vitest', 'depends_on', { scope: 'dev' }),
    edge('pkg:npm/app', 'pkg:npm/zod', 'imports', { modules: 3, sites: 4 }),
    edge('pkg:npm/app', 'pkg:npm/vitest', 'imports', { modules: 2, sites: 2 }),
    edge('pkg:npm/app', 'pkg:npm/mdast', 'imports', { modules: 1, sites: 1, typeOnly: true }),
    edge('pkg:npm/app', 'pkg:npm/chalk', 'imports', { modules: 1, sites: 1 }),
    edge('pkg:npm/app', 'pkg:npm/lib', 'imports', { modules: 5, sites: 9 }),
    edge('pkg:npm/app', 'pkg:npm/lib', 'calls', { calls: 7, modules: 2 }),
    edge('pkg:npm/app', 'pkg:npm/zod', 'calls', { calls: 9, modules: 3, version: '4.1.0' }),
  ],
}

describe('packageView import usage', async () => {
  const v = (await packageView(createInstanceQuery(inst, []), 'pkg:npm/app'))!

  it('says where each import is declared', () => {
    expect(v.imports!.map((i) => [i.target.label, i.declared, i.typeOnly])).toEqual([
      ['lib', 'undeclared', false],
      ['zod', 'self', false],
      ['vitest', 'ancestor', false],
      ['chalk', 'undeclared', false],
      ['mdast', 'self', true],
    ])
  })

  it('lists declared dependencies no module imports, @types counted by their base', () => {
    expect(v.unusedDeps!.map((d) => d.target.label)).toEqual(['left-pad'])
  })

  it('lists calls out, most first, with the version SCIP saw', () => {
    expect(v.calls!.map((c) => [c.target.label, c.calls, c.version ?? null])).toEqual([
      ['zod', 9, '4.1.0'],
      ['lib', 7, null],
    ])
  })

  it('lists who imports a package', async () => {
    const lib = (await packageView(createInstanceQuery(inst, []), 'pkg:npm/lib'))!
    expect(lib.calledBy?.map((c) => c.calls)).toEqual([7])
    expect(lib.importedBy).toEqual([
      { source: expect.objectContaining({ id: 'pkg:npm/app' }), modules: 5, sites: 9 },
    ])
  })
})
