/**
 * The instance format: what a walk of one repo produces and a store keeps. Kinds and
 * relations are the registry's (the `./registry` entry).
 *
 * Only `persisted` and `snapshot` kinds are stored. `on_demand` kinds (tasks) are never
 * written; an {@link OnDemandResolver} produces them when a query asks.
 */

/**
 * One reason a claim holds: what kind of source, how strong, where, and what was found.
 *
 * `Evidence` in `@osdlc/system-model` has the same shape, and a type test keeps the two the same.
 *
 * @experimental
 */
export interface Evidence {
  kind: string
  tier: number
  source: string
  found: string
}

/**
 * A technology a node uses, with the evidence for it. Its id is namespaced by category
 * (`lang:typescript`, `framework:nuxt`) or is a bare category (`test`).
 *
 * @experimental
 */
export interface Aspect {
  id: string
  evidence: Evidence[]
}

/**
 * One model element.
 *
 * @experimental
 */
export interface Node {
  /** Derived from the thing itself: `pkg:npm/@osdlc/system-model`, `tool:moon`, `cap:C-0002`. */
  id: string
  kind: string
  label: string
  /**
   * The containing node's id, when there is one. Its kind is one of this kind's `parents` in
   * the registry.
   */
  parent?: string
  /** Root-relative directory, for kinds that live on disk. */
  dir?: string
  aspects?: Aspect[]
  props: Record<string, unknown>
}

/**
 * A typed relation from one node to another, with the evidence for it.
 *
 * @experimental
 */
export interface Edge {
  from: string
  to: string
  rel: string
  props?: Record<string, unknown>
  evidence: Evidence[]
}

/**
 * One producer's run: what it can produce, whether it ran, and how long it took.
 *
 * @experimental
 */
export interface ProducerRun {
  id: string
  /** The repo it ran over, in a combined instance. */
  repo?: string
  kinds: string[]
  rels: string[]
  ran: boolean
  ms: number
  note?: string
}

/**
 * What one walk of a repo produces and a store keeps: the producers that ran, the nodes and the edges.
 *
 * @experimental
 */
export interface Instance {
  schema: 'system-model-instance/0'
  /** The checkout walked; empty for a combined instance, whose repos carry their own. */
  root: string
  revision: string
  producedAt: string
  producers: ProducerRun[]
  nodes: Node[]
  edges: Edge[]
}
