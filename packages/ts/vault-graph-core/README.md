# @osdlc/vault-graph-core

**Temporary and unpublished:** this package is private and not on npm, and its parts will move into
other libraries here.

Pure vault-graph builder: Obsidian-style link resolution and a nodes+edges
model computed from a neutral note input, with no filesystem access and no
rendering. Ships a `fromVaultIndex` adapter for `@osdlc/markdown-corpus`'s
scan model.

Its `resolve.ts` is a port of the `markdown-link` Rust crate's `LinkIndex`,
`resolve_from` and its `slug_collate` tie-break included.
`@osdlc/markdown-corpus` resolves links by
[other rules](../markdown-corpus/decisions/link-rules.md).

## Usage

```ts
import { buildGraph } from '@osdlc/vault-graph-core'

const graph = buildGraph([
  { path: 'a.md', title: 'A', bodyLinks: [{ target: 'b' }] },
  { path: 'b.md', title: 'B' },
])
// graph.nodes: both notes, ids 'a' and 'b'; graph.edges: one wikilink edge from 'a' to 'b'
```

## Install

Only packages in this repository's pnpm workspace can use it:

```json
{ "dependencies": { "@osdlc/vault-graph-core": "workspace:^" } }
```

ESM only. Node.js 22 or later.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
