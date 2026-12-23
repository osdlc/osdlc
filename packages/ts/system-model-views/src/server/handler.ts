/**
 * Answers the read API (`SHARD_PATHS`) from a query: the graph server's request
 * handler, framework-free, so any host mounts it (a Nitro route, a CLI server, a Tauri
 * command). Static builds write the same paths as files; this computes each path on its
 * first request and keeps the answer, but for `meta.json`: it reports the on-demand runs,
 * which other requests change.
 */
import {
  SHARD_PATHS,
  shardKey,
  type NodeShard,
  type SystemModelQuery,
} from '@osdlc/system-model-contract'
import { crossRepoView, packageView } from '../models/build.ts'
import { levelView } from '../models/level.ts'
import type { LevelSpec } from '../models/types.ts'

/**
 * Options for `createModelHandler`.
 *
 * @experimental
 */
export interface HandlerOptions {
  /** The levels a client may ask rollups for, such as every node of an explorer tree. */
  levels?: LevelSpec[]
  links?: Record<string, string>
}

/**
 * Returns the JSON body for a path relative to the API base, or undefined for a 404.
 *
 * @experimental
 */
export type ModelHandler = (path: string) => Promise<unknown>

/**
 * Makes a handler that answers the read API's paths from a query.
 *
 * @experimental
 */
export function createModelHandler(q: SystemModelQuery, opts: HandlerOptions = {}): ModelHandler {
  const levels = new Map((opts.levels ?? []).map((l) => [shardKey(l.id), l]))
  let ids: Promise<Map<string, string>> | undefined
  const idOf = async (key: string) => {
    ids ??= q.nodes().then(
      (ns) => new Map(ns.map((n) => [shardKey(n.id), n.id])),
      (e) => {
        ids = undefined
        throw e
      },
    )
    return (await ids).get(key)
  }
  const cache = new Map<string, Promise<unknown>>()
  const compute = async (rel: string): Promise<unknown> => {
    if (rel.split('/').length > 2) return undefined
    const [head, file] = rel.split('/', 2) as [string, string | undefined]
    const key = file?.endsWith('.json') ? file.slice(0, -'.json'.length) : undefined
    if (rel === SHARD_PATHS.links) return opts.links ?? {}
    if (head === 'kind' && key) {
      let kind: string
      try {
        kind = decodeURIComponent(key)
      } catch {
        return undefined
      }
      // Only the spelling SHARD_PATHS writes, so one route has one cache entry.
      return rel === SHARD_PATHS.kind(kind) ? q.nodes({ kind }) : undefined
    }
    if (head === 'view' && key === 'cross-repo') return crossRepoView(q)
    if (head === 'level' && key) {
      const l = levels.get(key)
      return l ? levelView(q, l) : undefined
    }
    if ((head === 'node' || head === 'entity') && key) {
      const id = await idOf(key)
      if (!id) return undefined
      // A known element with no detail view answers null, not 404: the panel asks for
      // every selection, and a repo or directory box is not an error.
      if (head === 'entity')
        return (await q.node(id))?.kind === 'package' ? packageView(q, id) : null
      const node = (await q.node(id))!
      const shard: NodeShard = {
        node,
        out: await q.edges({ from: id }),
        in: await q.edges({ to: id }),
      }
      return shard
    }
    return undefined
  }
  return (path) => {
    const rel = path.replace(/^\/+/, '')
    if (rel === SHARD_PATHS.meta) return q.meta()
    let p = cache.get(rel)
    if (!p) {
      p = compute(rel)
      cache.set(rel, p)
      // A failure, an unknown path and an empty list (an unknown kind) are not kept, so
      // scanning cannot grow the cache.
      p.then(
        (v) => (v === undefined || (Array.isArray(v) && v.length === 0)) && cache.delete(rel),
        () => cache.delete(rel),
      )
    }
    return p
  }
}
