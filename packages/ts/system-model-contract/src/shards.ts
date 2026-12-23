/**
 * The read API's resource layout, shared by every transport. A static build writes
 * these paths as JSON files under a base URL; a server answers the same paths as
 * routes. A client that reads them works against either by changing the base:
 *
 *   meta.json            InstanceMeta
 *   kind/<kind>.json     Node[] of one kind
 *   node/<key>.json      NodeShard: the node and every edge touching it
 *   links.json           optional: element id → page URL, written by a host with pages
 *   view/<name>.json     a whole-model view model the host computed (`cross-repo`), for
 *                        answers a per-node read cannot give
 *   level/<key>.json     LevelView: rollups for one level of containment (a repo, a
 *                        directory, a package), keyed by the level's id
 *   entity/<key>.json    the finished detail view of one element (a PackageView), so a
 *                        detail panel costs one request rather than one per neighbour
 *
 * `<key>` is {@link shardKey} of the node id, or of the level's id for `level/`.
 *
 * `<kind>` and `<name>` are percent-encoded, for a URL. A static host decodes the path it is
 * asked for, so it finds no file under an encoded name: a static build needs names that
 * encoding leaves alone. Every registry kind id is one, and so is `cross-repo`.
 *
 * `LevelView` and `PackageView` are view models a host defines; this package does not.
 */
import type { Edge, Node } from './instance.ts'

/**
 * One node with the edges leaving it (`out`) and entering it (`in`): the content of one `node/<key>.json` file.
 *
 * @experimental
 */
export interface NodeShard {
  node: Node
  out: Edge[]
  in: Edge[]
}

/**
 * A short, stable key for a node id: 64 bits as 16 hex digits, over the id's UTF-16 code units.
 * The first 32 bits are an FNV-1a. The other 32 are a variant with another seed that also XORs
 * in its own previous value shifted right by 7.
 * Ids run long (a qualified package id is often 100+ characters), past what some
 * filesystems allow in one name, so the key is a hash rather than an encoding. A server
 * indexes the same key; a writer that meets a collision must fail, not overwrite. This function
 * does not detect collisions and the hash is not cryptographic.
 *
 * @experimental
 */
export function shardKey(id: string): string {
  let a = 0x811c9dc5
  let b = 0x050c5d1f
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 7)
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

/**
 * The path of each resource of the read API, as a string or a function of its name or node id.
 *
 * @experimental
 */
export const SHARD_PATHS = {
  meta: 'meta.json',
  links: 'links.json',
  kind: (kind: string) => `kind/${encodeURIComponent(kind)}.json`,
  node: (id: string) => `node/${shardKey(id)}.json`,
  view: (name: string) => `view/${encodeURIComponent(name)}.json`,
  level: (id: string) => `level/${shardKey(id)}.json`,
  entity: (id: string) => `entity/${shardKey(id)}.json`,
} as const
