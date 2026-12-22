import { describe, expect, it } from 'vitest'
import type { Edge, Instance, Node } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import { structureGraph } from '../src/models/index.ts'

const node = (id: string, kind: string, props: Node['props'] = {}): Node => ({
  id,
  kind,
  label: id,
  ...(kind === 'package' ? { parent: 'repo:r', dir: id } : {}),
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
    node('repo:r', 'repo'),
    node('app', 'package'),
    node('lib', 'package'),
    node('util', 'package'),
    node('lone', 'package'),
    node('lib-id', 'library'),
    node('zod', 'library'),
  ],
  edges: [
    edge('lib', 'lib-id', 'alias_of'),
    edge('app', 'lib-id', 'depends_on'),
    edge('app', 'lib', 'imports', { sites: 9 }),
    edge('app', 'lib', 'calls', { calls: 7 }),
    edge('util', 'lib-id', 'depends_on'),
    edge('app', 'zod', 'imports', { sites: 3 }),
  ],
}

describe('structureGraph', async () => {
  const g = await structureGraph(createInstanceQuery(inst, []), 'repo:r')

  it('draws the linked packages and lists the rest', () => {
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['app', 'lib', 'util'])
    expect(g.unlinked.map((n) => n.id)).toEqual(['lone'])
  })

  it('draws one edge per pair, as its strongest relation, through published identities', () => {
    expect(g.edges.map((e) => [e.source, e.target, e.rel, e.weight, e.label])).toEqual([
      ['app', 'lib', 'calls', 16, '7 calls, 9 imports'],
      ['util', 'lib', 'depends_on', undefined, 'declared dependency'],
    ])
  })
})
