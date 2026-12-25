/**
 * @osdlc/vault-graph-core — pure vault-graph builder.
 *
 * Turns already-extracted note facts (paths, frontmatter, links, tags) into
 * the nodes+edges payload graph dashboards render: Obsidian-style link
 * resolution (`buildIndex`/`resolveTarget`), type derivation (frontmatter
 * `type:` else parent folder), lazy attachment nodes, `ghost:` nodes for
 * unresolved targets, per-edge dedupe with counts, and degree numbers.
 *
 * No filesystem access and no rendering: scanning/parsing is the caller's
 * job (or `fromVaultIndex` over `@osdlc/markdown-corpus`), and git-history
 * enrichment (firstSeen/lastTouched/commits) is deliberately left to
 * consumers, which merge it into the returned nodes themselves.
 *
 * ```ts
 * import { buildGraph, fromVaultIndex } from '@osdlc/vault-graph-core'
 * import { scanVault } from '@osdlc/markdown-corpus'
 *
 * const { notes, attachments } = fromVaultIndex(await scanVault('/path/to/vault'))
 * const graph = buildGraph(notes, { attachments })
 * ```
 */

export type { EdgeKind, GraphEdge, GraphNode, GraphStats, VaultGraph } from './types.ts'
export { buildIndex, normalizeTarget, resolveTarget, type LinkIndex } from './resolve.ts'
export {
  ATTACHMENT_EXTENSIONS,
  buildGraph,
  deriveType,
  type BuildGraphOptions,
  type GraphSourceAttachment,
  type GraphSourceBodyLink,
  type GraphSourceFrontmatterLink,
  type GraphSourceNote,
} from './build.ts'
export { extractFrontmatterLinks, trimFrontmatter } from './frontmatter.ts'
export { fromVaultIndex, type GraphSource } from './from-vault-index.ts'
