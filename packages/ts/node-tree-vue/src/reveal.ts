/**
 * Reveal a node: open its ancestors, page through any `more` row that hides
 * it, then focus its row. And step through a roll-up's marked addresses,
 * revealing each.
 *
 * The host passes the ancestor chain (from `useMarkerRollup.ancestorsOf`, or
 * its own address arithmetic): nothing here takes an address apart.
 */
import { nextTick, watch } from 'vue'
import type { MarkerRollup } from './useMarkerRollup.ts'
import type { NodeAddress, TreeRow, UseNodeTree } from './useNodeTree.ts'
import type { ScopeTarget } from './useScopedRead.ts'

/**
 * The part of `NodeTreePane`'s exposed API that reveal needs.
 *
 * @experimental
 */
export interface RevealPane {
  focusNode(scopeId: string, address: NodeAddress): boolean
}

/**
 * What {@link reveal} acts on: the tree, optionally the pane to focus, and the scope item.
 *
 * @experimental
 */
export interface RevealTarget<Item extends ScopeTarget = ScopeTarget> {
  tree: UseNodeTree<Item>
  /** Absent: open and load only, focus nothing. */
  pane?: RevealPane | null | undefined
  item: Item
}

/** Pages loaded per reveal at most, so a source that never ends cannot spin forever. */
const MAX_PAGES = 100

function until(test: () => boolean): Promise<void> {
  return new Promise((done) => {
    const stop = watch(
      test,
      (ok) => {
        if (!ok) return
        queueMicrotask(() => stop())
        done()
      },
      { immediate: true },
    )
  })
}

/** The latest reveal per tree. An older reveal still running stops at its next step. */
const latest = new WeakMap<object, number>()

/**
 * Open `ancestors` (top first), load further pages of any branch on the way
 * whose `more` row hides the next step, then focus `address`. Resolves to
 * whether the row was found (and, with a pane, focused). A later reveal on the
 * same tree supersedes this one: it then resolves `false` and focuses nothing.
 *
 * @experimental
 */
export async function reveal<Item extends ScopeTarget>(
  target: RevealTarget<Item>,
  address: NodeAddress,
  ancestors: readonly NodeAddress[],
): Promise<boolean> {
  return (await run(target, address, ancestors)) === true
}

/** `null` when a later reveal on the same tree took over. */
async function run<Item extends ScopeTarget>(
  target: RevealTarget<Item>,
  address: NodeAddress,
  ancestors: readonly NodeAddress[],
): Promise<boolean | null> {
  const { tree, item } = target
  const id = (latest.get(tree) ?? 0) + 1
  latest.set(tree, id)
  const current = () => latest.get(tree) === id

  // The top level lands through the scoped read; wait for a first one in flight.
  // A scope change made this tick (or earlier in this flush) reaches the read
  // through a pre-flush watcher, so let the flush run before asking whether a
  // read is in flight: until then the flags still describe the old scope.
  await nextTick()
  if (!current()) return null
  if (tree.pending.value && !tree.settled.value) {
    await until(() => tree.settled.value || !tree.pending.value)
    if (!current()) return null
  }
  await tree.expandChain(item, ancestors)
  if (!current()) return null
  const path = [...ancestors, address]
  const isMore = (row: TreeRow<Item>, branch: NodeAddress | null) =>
    row.role === 'more' && row.scopeId === item.id && row.parent === branch

  let found = false
  for (let pages = 0; pages <= MAX_PAGES; pages++) {
    const rows = tree.rows.value
    const shown = new Set<NodeAddress>()
    for (const row of rows) {
      if (row.role === 'node' && row.scopeId === item.id) shown.add(row.node!.address)
    }
    const missing = path.findIndex((step) => !shown.has(step))
    if (missing < 0) {
      found = true
      break
    }
    if (pages === MAX_PAGES) break
    const branch = missing === 0 ? null : path[missing - 1]!
    const more = rows.find((row) => isMore(row, branch))
    if (!more) break
    // A page already in flight (a click, an earlier reveal): wait for it.
    if (more.loading) {
      await until(() => !tree.rows.value.some((row) => isMore(row, branch) && row.loading))
    } else {
      // TODO: A page that fails leaves its `more` row in place, so this retries it up to MAX_PAGES
      // times. Stop when the branch ends in an error row.
      await tree.loadMore(more)
    }
    if (!current()) return null
  }
  if (!found) return false
  if (!target.pane) return true
  // The pane reads the new rows on the host's next render.
  await nextTick()
  if (!current()) return null
  return target.pane.focusNode(item.id, address)
}

/**
 * Reveal the marked address after `from` in tree order, wrapping. Resolves to
 * that address so the host can select it, or `null` when nothing is marked or
 * a later reveal on the same tree took over.
 *
 * @experimental
 */
export async function nextMarked<Item extends ScopeTarget, M, R>(
  target: RevealTarget<Item>,
  rollup: MarkerRollup<M, R>,
  from: NodeAddress | null,
): Promise<NodeAddress | null> {
  return step(target, rollup, rollup.next(from))
}

/**
 * As {@link nextMarked}, backwards.
 *
 * @experimental
 */
export async function previousMarked<Item extends ScopeTarget, M, R>(
  target: RevealTarget<Item>,
  rollup: MarkerRollup<M, R>,
  from: NodeAddress | null,
): Promise<NodeAddress | null> {
  return step(target, rollup, rollup.previous(from))
}

async function step<Item extends ScopeTarget, M, R>(
  target: RevealTarget<Item>,
  rollup: MarkerRollup<M, R>,
  to: NodeAddress | null,
): Promise<NodeAddress | null> {
  if (to === null) return null
  return (await run(target, to, rollup.ancestorsOf(to))) === null ? null : to
}
