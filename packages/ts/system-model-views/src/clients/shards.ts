/**
 * The query port over the read API's resource layout (`SHARD_PATHS`): static files or a
 * server's routes (`createModelHandler`), the same client either way. It fetches only what a view
 * asks for, one node's shard at a time, so a page stays small however large the model
 * is.
 *
 * What the layout cannot answer cheaply it does not pretend to: an edge query must
 * name `from` or `to`, and a node query a `kind`.
 */
import {
  SHARD_PATHS,
  type Edge,
  type InstanceMeta,
  type Node,
  type NodeShard,
  type SystemModelQuery,
} from '@osdlc/system-model-contract'
import type { LevelView, PackageView } from '../models/types.ts'

/**
 * Fetches a URL and returns its parsed JSON, or `undefined` for a 404.
 *
 * @experimental
 */
export type FetchJson = (url: string) => Promise<unknown>

const browserFetch: FetchJson = async (url) => {
  const r = await fetch(url)
  if (r.status === 404) return undefined
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  // A known element with no view answers null, which some servers send as an empty body.
  const text = await r.text()
  return text ? (JSON.parse(text) as unknown) : null
}

/**
 * A `SystemModelQuery` over the files of a static or served read API under `base`. Each file
 * is fetched once and kept, but for `meta.json`: a server's on-demand runs change it.
 *
 * It cannot list every node or every edge, so `nodes()` needs a `kind` and `edges()` needs
 * `from` or `to`; without them they throw. The views that read the whole model
 * (`packagesIndex`, `librariesView`, `crossRepoView`, `summaryView` and `structureGraph`)
 * therefore do not run over it.
 *
 * @experimental
 */
export function createShardQuery(
  base: string,
  fetchJson: FetchJson = browserFetch,
): SystemModelQuery {
  const root = base.endsWith('/') ? base : `${base}/`
  const cache = new Map<string, Promise<unknown>>()
  const get = <T>(rel: string): Promise<T | undefined> => {
    let p = cache.get(rel)
    if (!p) {
      p = fetchJson(root + rel)
      cache.set(rel, p)
      // A failed request is not kept: the next call fetches again.
      p.catch(() => cache.delete(rel))
    }
    return p as Promise<T | undefined>
  }
  const shard = (id: string) => get<NodeShard>(SHARD_PATHS.node(id))
  return {
    meta: async () => (await fetchJson(root + SHARD_PATHS.meta)) as InstanceMeta,
    node: async (id) => (await shard(id))?.node,
    nodes: async (f = {}) => {
      if (f.kind === undefined) throw new Error('shard query: nodes() needs a kind')
      const ns = (await get<Node[]>(SHARD_PATHS.kind(f.kind))) ?? []
      return f.parent === undefined ? ns : ns.filter((n) => n.parent === f.parent)
    },
    edges: async (f = {}) => {
      const id = f.from ?? f.to
      if (id === undefined) throw new Error('shard query: edges() needs from or to')
      const s = await shard(id)
      const es: Edge[] = s ? (f.from !== undefined ? s.out : s.in) : []
      return es.filter(
        (e) =>
          (f.to === undefined || e.to === f.to) &&
          (f.from === undefined || e.from === f.from) &&
          (f.rel === undefined || e.rel === f.rel),
      )
    },
  }
}

/**
 * The optional id → page URL map a host with pages writes beside the shards.
 *
 * @experimental
 */
export async function loadLinks(
  base: string,
  fetchJson: FetchJson = browserFetch,
): Promise<Record<string, string>> {
  const root = base.endsWith('/') ? base : `${base}/`
  return ((await fetchJson(root + SHARD_PATHS.links)) as Record<string, string> | undefined) ?? {}
}

/**
 * A whole-model view model the host wrote beside the shards (`view/<name>.json`).
 *
 * @experimental
 */
export async function loadView<T>(
  base: string,
  name: string,
  fetchJson: FetchJson = browserFetch,
): Promise<T | undefined> {
  const root = base.endsWith('/') ? base : `${base}/`
  return ((await fetchJson(root + SHARD_PATHS.view(name))) as T | null | undefined) ?? undefined
}

/**
 * The two computed views a detail panel reads; see `SHARD_PATHS.entity` and `.level`.
 *
 * @experimental
 */
export interface DetailsClient {
  entity(id: string): Promise<PackageView | undefined>
  level(id: string): Promise<LevelView | undefined>
}

/**
 * A `DetailsClient` that fetches one element's details and level under `base`.
 *
 * @experimental
 */
export function createDetailsClient(
  base: string,
  fetchJson: FetchJson = browserFetch,
): DetailsClient {
  const root = base.endsWith('/') ? base : `${base}/`
  return {
    entity: async (id) =>
      ((await fetchJson(root + SHARD_PATHS.entity(id))) as PackageView | null | undefined) ??
      undefined,
    level: async (id) =>
      ((await fetchJson(root + SHARD_PATHS.level(id))) as LevelView | null | undefined) ??
      undefined,
  }
}
