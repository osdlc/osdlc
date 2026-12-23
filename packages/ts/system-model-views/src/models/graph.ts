/**
 * Graph view models: nodes and edges ready for a graph renderer, built over the query
 * port. Like the other models they carry no URLs and no colours; the component and
 * its host decide those.
 */
import type { SystemModelQuery } from '@osdlc/system-model-contract'
import { refOf } from './build.ts'
import { packagesIn } from './repo.ts'
import type { CrossRepoView, Ref } from './types.ts'

/**
 * One node of a `GraphView`: a `Ref` with its place in the layout.
 *
 * @experimental
 */
export interface GraphNode extends Ref {
  /** Where it sits relative to the focus: `focus`, upstream (`in`) or downstream (`out`). */
  side: 'focus' | 'in' | 'out'
  /** Set on a node that stands for elements left out: "+12 more". */
  more?: number
}

/**
 * One edge of a `GraphView`.
 *
 * @experimental
 */
export interface GraphEdge {
  source: string
  target: string
  rel: string
  /** A count the edge summarizes, such as package dependencies between two repos. */
  weight?: number
  /** True when the edge crosses repos. */
  crossRepo?: boolean
  /** What the edge says, on hover; the relation when unset. */
  label?: string
}

/**
 * Nodes and edges ready to draw, with the focus node if there is one.
 *
 * @experimental
 */
export interface GraphView {
  focus?: string
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/**
 * Options for `neighbourhoodGraph`.
 *
 * @experimental
 */
export interface NeighbourhoodOptions {
  /**
   * Relations followed outward from the focus. Default `depends_on`, `uses_tool`,
   * `realizes`, `alias_of` and `contains`.
   */
  out?: string[]
  /** Relations followed inward to the focus. Default `depends_on`, `contains` and `alias_of`. */
  in?: string[]
  /** Most neighbours kept per relation and direction; the rest fold into one node. Default 40. */
  limit?: number
}

const OUT = ['depends_on', 'uses_tool', 'realizes', 'alias_of', 'contains']
const IN = ['depends_on', 'contains', 'alias_of']

/**
 * The focus and its direct neighbours. A package that is the source of a library
 * identity also shows the identity's users, so dependencies from other repos appear; that
 * needs `alias_of` followed out and `depends_on` followed in, as they are by default.
 *
 * @experimental
 */
export async function neighbourhoodGraph(
  q: SystemModelQuery,
  focus: string,
  opts: NeighbourhoodOptions = {},
): Promise<GraphView | undefined> {
  const f = await q.node(focus)
  if (!f) return undefined
  const limit = opts.limit ?? 40
  const nodes = new Map<string, GraphNode>([[f.id, { ...refOf(f), side: 'focus' }]])
  const edges: GraphEdge[] = []
  const drawn = new Set<string>()
  // The focus can use its own published identity, whose users are followed too.
  const draw = (source: string, target: string, rel: string) => {
    const key = `${source}\0${target}\0${rel}`
    if (!drawn.has(key)) edges.push({ source, target, rel })
    drawn.add(key)
  }
  const add = async (id: string, side: 'in' | 'out') => {
    if (nodes.has(id)) return true
    const n = await q.node(id)
    if (!n) return false
    nodes.set(id, { ...refOf(n), side })
    return true
  }
  const follow = async (from: string, rel: string, dir: 'out' | 'in') => {
    const es = await q.edges(dir === 'out' ? { from, rel } : { to: from, rel })
    // A dependency declared in two scopes has two edges, and is one neighbour.
    const others = [...new Set(es.map((e) => (dir === 'out' ? e.to : e.from)))]
    for (const other of others.slice(0, limit))
      if (await add(other, dir))
        if (dir === 'out') draw(from, other, rel)
        else draw(other, from, rel)
    if (others.length > limit) {
      const id = `more:${from}:${dir}:${rel}`
      nodes.set(id, {
        id,
        kind: 'more',
        label: `+${others.length - limit} more`,
        side: dir,
        more: others.length - limit,
      })
      if (dir === 'out') draw(from, id, rel)
      else draw(id, from, rel)
    }
  }
  for (const rel of opts.out ?? OUT) await follow(f.id, rel, 'out')
  const inward = opts.in ?? IN
  for (const rel of inward) await follow(f.id, rel, 'in')
  const identities = new Set<string>()
  for (const e of await q.edges({ from: f.id, rel: 'alias_of' })) {
    // Not drawn when `alias_of` is not followed or the limit folded it: its users would
    // point at a node that is not there.
    if (!nodes.has(e.to)) continue
    identities.add(e.to)
    if (inward.includes('depends_on')) await follow(e.to, 'depends_on', 'in')
  }
  // A library identity has no repo of its own; one the focus publishes counts as the
  // focus's, so a dependency on it from another repo shows as crossing.
  const repoOf = (id: string) => (identities.has(id) ? nodes.get(f.id)?.repo : nodes.get(id)?.repo)
  for (const e of edges) {
    const a = repoOf(e.source)
    const b = repoOf(e.target)
    if (a && b && a !== b) e.crossRepo = true
  }
  return { focus: f.id, nodes: [...nodes.values()], edges }
}

/**
 * Repos as nodes, cross-repo package dependencies as weighted edges. A linked repo that is
 * not in the view's `repos` (one nested in another) is a node too.
 *
 * @experimental
 */
export function repoGraph(view: CrossRepoView): GraphView {
  const repos = new Map(
    [...view.repos, ...view.links.flatMap((l) => [l.from, l.to])].map((r) => [r.id, r]),
  )
  return {
    nodes: [...repos.values()].map((r) => ({ ...r, side: 'focus' as const })),
    edges: view.links.map((l) => ({
      source: l.from.id,
      target: l.to.id,
      rel: 'depends_on',
      weight: l.count,
      crossRepo: true,
      label: `${l.count} package dependencies`,
    })),
  }
}

/** The strongest relation first: an edge between two packages shows the first it has. */
const STRUCTURE_RELS = ['calls', 'imports', 'depends_on'] as const

/**
 * One repo's packages and how they connect: an edge from a package to another in the
 * same repo that it calls, imports or declares a dependency on (through the library
 * identity the other publishes). One edge per pair, as its strongest relation, weighted
 * by its call and import sites together when it has them. When any package is linked,
 * packages with no links are left out (a force layout flings them to the edges and shrinks
 * the rest) and listed in `unlinked`; when none is, every package is drawn.
 *
 * `repo` is a repo that was walked. The packages of a repo nested in it count as its own.
 *
 * @experimental
 */
export async function structureGraph(
  q: SystemModelQuery,
  repo: string,
): Promise<GraphView & { unlinked: Ref[] }> {
  const packages = await packagesIn(q, repo)
  const ids = new Set(packages.map((p) => p.id))
  // A library identity a package here publishes stands for that package.
  const publisher = new Map<string, string>()
  for (const e of await q.edges({ rel: 'alias_of' }))
    if (ids.has(e.from)) publisher.set(e.to, e.from)
  const pairs = new Map<string, { rel: string; calls: number; imports: number }>()
  for (const rel of STRUCTURE_RELS)
    for (const e of await q.edges({ rel })) {
      if (!ids.has(e.from)) continue
      const to = ids.has(e.to) ? e.to : publisher.get(e.to)
      if (!to || to === e.from) continue
      const key = `${e.from}\0${to}`
      const p = pairs.get(key) ?? { rel, calls: 0, imports: 0 }
      if (rel === 'calls') p.calls += typeof e.props?.calls === 'number' ? e.props.calls : 0
      if (rel === 'imports') p.imports += typeof e.props?.sites === 'number' ? e.props.sites : 0
      pairs.set(key, p)
    }
  const edges: GraphEdge[] = [...pairs].map(([key, p]) => {
    const [source, target] = key.split('\0') as [string, string]
    const parts = [
      ...(p.calls ? [`${p.calls} calls`] : []),
      ...(p.imports ? [`${p.imports} imports`] : []),
    ]
    const weight = p.calls + p.imports
    return {
      source,
      target,
      rel: p.rel,
      ...(weight ? { weight } : {}),
      label: parts.length ? parts.join(', ') : 'declared dependency',
    }
  })
  const linked = new Set(edges.flatMap((e) => [e.source, e.target]))
  const shown = linked.size ? packages.filter((p) => linked.has(p.id)) : packages
  return {
    nodes: shown.map((p) => ({ ...refOf(p), side: 'focus' as const })),
    edges,
    unlinked: linked.size ? packages.filter((p) => !linked.has(p.id)).map(refOf) : [],
  }
}
