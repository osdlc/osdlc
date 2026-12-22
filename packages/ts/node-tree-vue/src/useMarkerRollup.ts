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
  /** Every address on a marked chain → its children on those chains. `''` is the top. */
  children: Map<NodeAddress | '', NodeAddress[]>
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
    const children = new Map<NodeAddress | '', NodeAddress[]>()
    // Each placed address → its parent. Doubles as the `parentOf` cache: an
    // ancestor is reached once per marker under it, and is asked only once.
    const parents = new Map<NodeAddress, NodeAddress | null>()
    /** Record `address` under `parent`. False when it was already placed. */
    const place = (address: NodeAddress, parent: NodeAddress | null): boolean => {
      if (parents.has(address)) return false
      parents.set(address, parent)
      // TODO: `''` is both the top sentinel and a possible address, so an address '' loops the
      // `addresses` walk below. Key the top apart from every address.
      const key = parent ?? ''
      const list = children.get(key)
      if (list) list.push(address)
      else children.set(key, [address])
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
  const addresses = computed<readonly NodeAddress[]>(() => {
    const map = toValue(markers)
    const { children } = pass.value
    const out: NodeAddress[] = []
    const stack: NodeAddress[] = [...(children.get('') ?? [])].sort(compare).reverse()
    while (stack.length > 0) {
      const address = stack.pop()!
      if (map.has(address)) out.push(address)
      const below = children.get(address)
      if (below) {
        below.sort(compare)
        for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]!)
      }
    }
    return out
  })

  function ancestorsOf(address: NodeAddress): NodeAddress[] {
    const chain: NodeAddress[] = []
    for (let p = parentOf(address); p !== null; p = parentOf(p)) chain.push(p)
    return chain.reverse()
  }

  /** Tree order over any two addresses, marked or not. */
  function treeCompare(a: NodeAddress, b: NodeAddress): number {
    if (a === b) return 0
    const ca = [...ancestorsOf(a), a]
    const cb = [...ancestorsOf(b), b]
    const n = Math.min(ca.length, cb.length)
    for (let i = 0; i < n; i++) {
      if (ca[i] !== cb[i]) return compare(ca[i]!, cb[i]!)
    }
    return ca.length - cb.length
  }

  /** The index of the first marked address after `from` (`after`) or at/after it. */
  function lowerBound(list: readonly NodeAddress[], from: NodeAddress, after: boolean): number {
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const c = treeCompare(list[mid]!, from)
      if (c < 0 || (after && c === 0)) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  function next(from: NodeAddress | null): NodeAddress | null {
    const list = addresses.value
    if (list.length === 0) return null
    if (from === null) return list[0]!
    const at = lowerBound(list, from, true)
    return list[at % list.length]!
  }

  function previous(from: NodeAddress | null): NodeAddress | null {
    const list = addresses.value
    if (list.length === 0) return null
    if (from === null) return list[list.length - 1]!
    const at = lowerBound(list, from, false) - 1
    return list[(at + list.length) % list.length]!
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
