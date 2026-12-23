/**
 * The ports of the system model. The layers above the contract meet at these:
 *
 * - an engine runs {@link Producer}s into an {@link Instance} and keeps it in an
 *   {@link InstanceStore};
 * - an output provider (API, static site, CLI) answers {@link SystemModelQuery};
 * - views read only {@link SystemModelQuery}, so one view runs on live data or on a
 *   build-time snapshot without knowing which.
 *
 * The query is async throughout: a remote provider (Tauri, HTTP) cannot answer
 * synchronously, and an in-memory one loses nothing by awaiting.
 */
import type { Edge, Evidence, Instance, Node, ProducerRun } from './instance.ts'

// ---- query ----

/**
 * Narrows a node query to one kind, one parent, or both.
 *
 * @experimental
 */
export interface NodeFilter {
  kind?: string
  parent?: string
}

/**
 * Narrows an edge query by its ends and its relation.
 *
 * @experimental
 */
export interface EdgeFilter {
  from?: string
  to?: string
  rel?: string
}

/**
 * One on-demand kind's resolution, as the query reports it.
 *
 * @experimental
 */
export interface OnDemandRun {
  kind: string
  resolved: boolean
  ms: number
  /** Sources the resolver could not read this time (a runner that needs its binary). */
  skipped?: string[]
  note?: string
}

/**
 * The instance header a query returns: schema, root, revision, time, producers and on-demand runs.
 *
 * @experimental
 */
export interface InstanceMeta {
  schema: Instance['schema']
  root: string
  revision: string
  producedAt: string
  producers: ProducerRun[]
  onDemand: OnDemandRun[]
}

/**
 * Read access to one system model. On-demand kinds are invisible as such: asking for
 * `kind: 'task'`, or for a relation an on-demand resolver provides, resolves it first.
 * A filter naming neither kind nor relation resolves every on-demand kind.
 *
 * @experimental
 */
export interface SystemModelQuery {
  meta(): Promise<InstanceMeta>
  node(id: string): Promise<Node | undefined>
  nodes(filter?: NodeFilter): Promise<Node[]>
  edges(filter?: EdgeFilter): Promise<Edge[]>
}

// ---- engine ----

/**
 * What a producer sees and writes while it runs. Producers run in order, so a later one
 * reads what earlier ones built: the detect producer attaches tools to the packages
 * the manifest scanner found, and adds the packages it alone can see.
 *
 * @experimental
 */
export interface ProducerContext {
  root: string
  revision: string
  /** The repo being walked: its node id (`repo:github.com/osdlc/osdlc`) and label. */
  repo: RepoIdentity
  /** Every node produced so far. */
  readonly nodes: ReadonlyMap<string, Node>
  /** The package or repo node at a root-relative directory (`''` is the root). */
  ownerAt(dir: string): Node | undefined
  /** The deepest package or repo whose directory contains `dir`, excluding `dir` itself. */
  containerOf(dir: string): Node
  /** Add a node, or merge into the one with this id: props shallow-merge, aspects merge evidence. */
  upsert(node: Node): Node
  edge(edge: Edge): void
  aspect(nodeId: string, aspect: string, evidence: Evidence): void
}

/**
 * The repo being walked: its node id, a label and, when it has a remote, its URL.
 *
 * @experimental
 */
export interface RepoIdentity {
  id: string
  label: string
  /** Where the repo lives, when it has a remote: `https://github.com/osdlc/osdlc`. */
  url?: string
}

/**
 * What a producer reports about its run. `ran: false` means it had nothing to read.
 *
 * @experimental
 */
export interface ProducerResult {
  ran?: boolean
  note?: string
}

/**
 * A source of model elements: one library call mapped onto the registry's kinds.
 *
 * @experimental
 */
export interface Producer {
  id: string
  kinds: string[]
  rels: string[]
  produce(ctx: ProducerContext): Promise<ProducerResult | void>
}

/**
 * Produces an on-demand kind from its source of truth when a query asks. Never stored.
 *
 * @experimental
 */
export interface OnDemandResolver {
  kind: string
  /** Relations this resolver's edges use; a query for one of them resolves the kind. */
  rels: string[]
  /**
   * For a resolver scoped to part of the model (one repo of a combined model): whether
   * an element id falls in its scope. A query that names an id resolves only the scoped
   * resolvers that cover it, or every one when none does (a global tool, say). Unscoped
   * resolvers leave this out and always resolve.
   */
  covers?(id: string): boolean
  resolve(ctx: {
    root: string
    nodes: readonly Node[]
  }): Promise<{ nodes: Node[]; edges: Edge[]; skipped?: string[]; note?: string }>
}

/**
 * Loads and saves one instance. `load` returns `undefined` when nothing is stored yet.
 *
 * @experimental
 */
export interface InstanceStore {
  load(): Promise<Instance | undefined>
  save(instance: Instance): Promise<void>
}
