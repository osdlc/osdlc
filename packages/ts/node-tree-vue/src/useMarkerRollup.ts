/**
 * `useMarkerRollup` — per-address markers, folded into every ancestor.
 *
 * A host marks some addresses (changed files, git states, lint hits) and wants
 * each folder above a mark to say so, whether or not that folder has been
 * opened. The roll-up never reads the tree's rows or its source: it walks
 * `parentOf` from each marked address to the top, so an unloaded folder still
 * shows what is under it.
 *
 * Addresses stay opaque. `parentOf` comes from the host, which knows how its
 * addresses nest; this file never splits one.
 *
 * One roll-up covers one scope item. A multi-root host makes one per item and
 * picks by `row.scopeId`.
 */
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import type { NodeAddress } from './useNodeTree.ts'

/**
 * Options for {@link useMarkerRollup}: how addresses nest, how markers fold and how siblings order.
 *
 * @experimental
 */
export interface MarkerRollupOptions<M, R> {
  /** The address's container, or `null` at the top. Required: addresses are opaque here. */
  parentOf: (address: NodeAddress) => NodeAddress | null
  /**
   * Fold one descendant's marker into a folder's value. `acc` is `undefined`
   * for the first marker. The accumulator is private to one pass, so the fold
   * may mutate and return it.
   */
  fold: (acc: R | undefined, marker: M) => R
  /**
   * Order two siblings the way the source shows them. Tree order follows from
   * it: two addresses compare by their ancestors at the first level where the
   * chains differ, and an ancestor comes before its descendants.
   */
  compare: (a: NodeAddress, b: NodeAddress) => number
}

/**
 * What {@link useMarkerRollup} returns: lookups for a row, and stepping through marked addresses.
 *
 * @experimental
 */
export interface MarkerRollup<M, R> {
  /** The row's own marker. */
  markerOf: (address: NodeAddress) => M | undefined
  /** The fold of every descendant's marker; `undefined` when none is marked. */
  rolledUpOf: (address: NodeAddress) => R | undefined
  /** Marked addresses, in tree order. Sorted only when read. */
  addresses: ComputedRef<readonly NodeAddress[]>
  /** The marked address after `from` in tree order, wrapping. `null` = from the top. */
  next: (from: NodeAddress | null) => NodeAddress | null
  /** The marked address before `from` in tree order, wrapping. `null` = from the bottom. */
  previous: (from: NodeAddress | null) => NodeAddress | null
  /** `address`'s ancestors, top first: the chain `expandChain` takes. */
  ancestorsOf: (address: NodeAddress) => NodeAddress[]
}

interface Pass<R> {
  rolled: Map<NodeAddress, R>
  /** Every address on a marked chain → its children on those chains. `null` is the top. */
  children: Map<NodeAddress | null, NodeAddress[]>
}

interface Order {
  /** The marked addresses, in tree order. */
  marked: NodeAddress[]
  /** Every address on a marked chain → how many marked addresses come before it. */
  before: Map<NodeAddress, number>
}

/**
 * Markers are read from `markers` as a whole: replace the map to change them.
 * The fold is O(markers × depth) per change; lookups are Map reads.
 *
 * @experimental
 */
export function useMarkerRollup<M, R>(
  markers: MaybeRefOrGetter<ReadonlyMap<NodeAddress, M>>,
  options: MarkerRollupOptions<M, R>,
): MarkerRollup<M, R> {
  const { parentOf, fold, compare } = options

  const pass = computed<Pass<R>>(() => {
    const rolled = new Map<NodeAddress, R>()
    const children = new Map<NodeAddress | null, NodeAddress[]>()
    // Each placed address → its parent. Doubles as the `parentOf` cache: an
    // ancestor is reached once per marker under it, and is asked only once.
    const parents = new Map<NodeAddress, NodeAddress | null>()
    /** Record `address` under `parent`. False when it was already placed. */
    const place = (address: NodeAddress, parent: NodeAddress | null): boolean => {
      if (parents.has(address)) return false
      parents.set(address, parent)
      const list = children.get(parent)
      if (list) list.push(address)
      else children.set(parent, [address])
      return true
    }
    for (const [address, marker] of toValue(markers)) {
      let parent = parents.has(address) ? parents.get(address)! : parentOf(address)
      // Once a chain meets a placed address, everything above it is placed.
      let placing = place(address, parent)
      while (parent !== null) {
        rolled.set(parent, fold(rolled.get(parent), marker))
        let above: NodeAddress | null
        if (placing) {
          above = parentOf(parent)
          placing = place(parent, above)
        } else {
          above = parents.get(parent)!
        }
        parent = above
      }
    }
    return { rolled, children }
  })

  // A depth-first walk of the marked chains, each level sorted with `compare`.
  // It sorts siblings only, so it calls `compare` far less than sorting the
  // marked addresses against each other would.
  const order = computed<Order>(() => {
    const map = toValue(markers)
    const { children } = pass.value
    const marked: NodeAddress[] = []
    const before = new Map<NodeAddress, number>()
    const stack: NodeAddress[] = [...(children.get(null)?.sort(compare) ?? [])].reverse()
    while (stack.length > 0) {
      const address = stack.pop()!
      before.set(address, marked.length)
      if (map.has(address)) marked.push(address)
      const below = children.get(address)
      if (below) {
        below.sort(compare)
        for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]!)
      }
    }
    return { marked, before }
  })
  const addresses = computed<readonly NodeAddress[]>(() => order.value.marked)

  function ancestorsOf(address: NodeAddress): NodeAddress[] {
    const chain: NodeAddress[] = []
    for (let p = parentOf(address); p !== null; p = parentOf(p)) chain.push(p)
    return chain.reverse()
  }

  /**
   * How many marked addresses come before `from` in tree order. An address off
   * the marked chains goes after the siblings that `compare` does not put
   * after it, there or at the nearest level above that has any.
   */
  function countBefore(from: NodeAddress): number {
    const { marked, before } = order.value
    const { children } = pass.value
    const own = before.get(from)
    if (own !== undefined) return own
    for (let step: NodeAddress | null = from; step !== null;) {
      const address: NodeAddress = step
      const parent = parentOf(address)
      const siblings = children.get(parent) ?? []
      const following = before.has(address)
        ? siblings[siblings.indexOf(address) + 1]
        : siblings.find((sibling) => compare(sibling, address) > 0)
      if (following !== undefined) return before.get(following)!
      step = parent
    }
    return marked.length
  }

  function next(from: NodeAddress | null): NodeAddress | null {
    const list = addresses.value
    if (list.length === 0) return null
    if (from === null) return list[0]!
    const before = countBefore(from)
    // A marked `from` is itself the one at `before`.
    return list[(list[before] === from ? before + 1 : before) % list.length]!
  }

  function previous(from: NodeAddress | null): NodeAddress | null {
    const list = addresses.value
    if (list.length === 0) return null
    if (from === null) return list[list.length - 1]!
    return list[(countBefore(from) - 1 + list.length) % list.length]!
  }

  return {
    markerOf: (address) => toValue(markers).get(address),
    rolledUpOf: (address) => pass.value.rolled.get(address),
    addresses,
    next,
    previous,
    ancestorsOf,
  }
}
