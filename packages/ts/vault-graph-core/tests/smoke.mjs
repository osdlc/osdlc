// Runs the BUILT package under Node. The unit tests run on the TypeScript
// source, so a broken emit could pass them. `pnpm run smoke` runs this, where
// the package name resolves through `exports` to this package's own dist/.

import { strict as assert } from 'node:assert'

import { createVaultIndex } from '@osdlc/markdown-corpus'
import { buildGraph, fromVaultIndex } from '@osdlc/vault-graph-core'

const { notes, attachments } = fromVaultIndex(
  createVaultIndex([
    { path: 'a.md', links: ['b'], frontmatter: { up: '[[b]]' } },
    { path: 'b.md', frontmatter: { title: 'B' } },
  ]),
)
const graph = buildGraph(notes, { attachments })
assert.deepEqual(
  graph.nodes.map((n) => n.id),
  ['a', 'b'],
)
assert.deepEqual(
  graph.edges.map((e) => [e.source, e.target, e.kind]),
  [
    ['a', 'b', 'wikilink'],
    ['a', 'b', 'frontmatter'],
  ],
)
