import { expect, test } from 'vitest'

// The README example, run through the package name the way a consumer imports it.
import { buildGraph } from '@osdlc/vault-graph-core'

test('README: buildGraph links two notes', () => {
  const graph = buildGraph([
    { path: 'a.md', title: 'A', bodyLinks: [{ target: 'b' }] },
    { path: 'b.md', title: 'B' },
  ])
  expect(graph.nodes.length).toBe(2)
  expect(graph.edges.length).toBe(1)
})
