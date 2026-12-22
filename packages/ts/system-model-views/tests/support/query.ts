// Test support: a SystemModelQuery over an in-memory instance.
/**
 * The query port over an instance held in memory: what a static build, a CLI or a local
 * server answers with. On-demand kinds are resolved on first use and kept for the life of
 * the query, never written back to the instance. A query that names an element resolves
 * only the scoped resolvers covering it (see `OnDemandResolver.covers`).
 */
import type {
  Edge,
  EdgeFilter,
  Instance,
  NodeFilter,
  OnDemandResolver,
  OnDemandRun,
  SystemModelQuery,
} from '@osdlc/system-model-contract'

export function createInstanceQuery(
  instance: Instance,
  resolvers: OnDemandResolver[] = [],
): SystemModelQuery {
  const byId = new Map(instance.nodes.map((n) => [n.id, n]))
  const nodes = [...instance.nodes]
  const edges = [...instance.edges]
  let from = index(edges, (e) => e.from)
  let to = index(edges, (e) => e.to)
  // One run per resolver: a combined model has a resolver per repo for the same kind.
  const runs = resolvers.map((r): OnDemandRun => ({ kind: r.kind, resolved: false, ms: 0 }))
  const pending = new Map<OnDemandResolver, Promise<void>>()

  const resolve = (r: OnDemandResolver): Promise<void> => {
    let p = pending.get(r)
    if (!p) {
      p = (async () => {
        const t = Date.now()
        const out = await r.resolve({ root: instance.root, nodes: instance.nodes })
        for (const n of out.nodes) {
          if (byId.has(n.id)) continue
          byId.set(n.id, n)
          nodes.push(n)
        }
        edges.push(...out.edges)
        from = index(edges, (e) => e.from)
        to = index(edges, (e) => e.to)
        runs[resolvers.indexOf(r)] = {
          kind: r.kind,
          resolved: true,
          ms: Date.now() - t,
          ...(out.skipped?.length ? { skipped: out.skipped } : {}),
          ...(out.note ? { note: out.note } : {}),
        }
      })()
      pending.set(r, p)
    }
    return p
  }
  /**
   * Resolve what a query needs: resolvers of `kind`, or whose relations include `rel`
   * (every resolver when neither is given). When the query names an element `id`, only
   * the scoped resolvers covering it, unless none does.
   */
  const need = async (kind?: string, rel?: string, id?: string): Promise<void> => {
    const wanted = resolvers.filter(
      (r) =>
        (kind === undefined && rel === undefined) ||
        r.kind === kind ||
        (rel !== undefined && r.rels.includes(rel)),
    )
    const scoped = id === undefined ? [] : wanted.filter((r) => r.covers?.(id) ?? true)
    await Promise.all((scoped.length ? scoped : wanted).map(resolve))
  }

  return {
    meta: async () => ({
      schema: instance.schema,
      root: instance.root,
      revision: instance.revision,
      producedAt: instance.producedAt,
      producers: instance.producers,
      onDemand: mergeRuns(runs),
    }),
    node: async (id) => {
      if (!byId.has(id)) {
        const kind = resolvers.find((x) => id.startsWith(`${x.kind}:`))?.kind
        if (kind) await need(kind, undefined, id)
      }
      return byId.get(id)
    },
    nodes: async (f: NodeFilter = {}) => {
      if (f.kind === undefined || resolvers.some((r) => r.kind === f.kind)) await need(f.kind)
      return nodes.filter(
        (n) =>
          (f.kind === undefined || n.kind === f.kind) &&
          (f.parent === undefined || n.parent === f.parent),
      )
    },
    edges: async (f: EdgeFilter = {}) => {
      await need(undefined, f.rel, f.from ?? f.to)
      const base =
        f.from !== undefined
          ? (from.get(f.from) ?? [])
          : f.to !== undefined
            ? (to.get(f.to) ?? [])
            : edges
      return base.filter(
        (e: Edge) =>
          (f.to === undefined || e.to === f.to) &&
          (f.from === undefined || e.from === f.from) &&
          (f.rel === undefined || e.rel === f.rel),
      )
    },
  }
}

/** One run per kind: resolved once every resolver of the kind has run. */
function mergeRuns(runs: OnDemandRun[]): OnDemandRun[] {
  const out = new Map<string, OnDemandRun>()
  for (const r of runs) {
    const prev = out.get(r.kind)
    if (!prev) {
      out.set(r.kind, { ...r })
      continue
    }
    prev.resolved &&= r.resolved
    prev.ms += r.ms
    const skipped = new Set([...(prev.skipped ?? []), ...(r.skipped ?? [])])
    if (skipped.size) prev.skipped = [...skipped]
    const note = [prev.note, r.note].filter(Boolean).join('; ')
    if (note) prev.note = note
  }
  return [...out.values()]
}

function index<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of xs) {
    const k = key(x)
    const l = m.get(k)
    if (l) l.push(x)
    else m.set(k, [x])
  }
  return m
}
