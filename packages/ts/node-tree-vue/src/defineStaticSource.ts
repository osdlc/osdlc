/**
 * `defineStaticSource` — a {@link NodeSource} over entries already in memory.
 *
 * For a tree whose data the host holds whole: a snapshot's changed paths, a
 * manual's contents, a config's sections. Every folder lists in one page,
 * never truncated: the data is already here, and the pane's windowing handles
 * size. A `more` row in a flat list of 16,000 files would make the user click
 * thirty times.
 *
 * Each folder's children are sorted the first time it is listed, not when the
 * source is built, so a 50,000-entry source costs one pass to index and a
 * sort only for the folders someone opens.
 */
import {
  defineNodeSource,
  type NodeAddress,
  type NodeSource,
  type TreeNode,
} from './useNodeTree.ts'
import type { ScopeTarget } from './useScopedRead.ts'

/**
 * One node, as the host holds it. `parent` is `null` at the top. Addresses
 * are unique: a repeated address is dropped, and the first entry wins.
 *
 * @experimental
 */
export interface StaticEntry {
  address: NodeAddress
  parent: NodeAddress | null
  label: string
  kind: 'container' | 'leaf'
}

/**
 * Options for {@link defineStaticSource}.
 *
 * @experimental
 */
export interface StaticSourceOptions {
  /**
   * Sibling order. Default: containers first, then by label with the default
   * `Intl.Collator`. Pass a comparator for numeric order (`x9` before `x10`):
   * a numeric collator costs about 25x more per comparison. `'input'` keeps
   * the order the entries came in.
   */
  compare?: ((a: StaticEntry, b: StaticEntry) => number) | 'input'
  /**
   * List every leaf at the top, in input order, labelled by its address: a flat
   * list that wants the pane's windowing and keyboard model. Containers are
   * left out, since a flat list has nothing to open. `compare` is ignored.
   */
  flat?: boolean
}

/**
 * A {@link NodeSource} over in-memory entries, with the order and parent lookups a marker roll-up needs.
 *
 * @experimental
 */
export interface StaticSource<
  Item extends ScopeTarget = ScopeTarget,
  T = unknown,
> extends NodeSource<Item, T> {
  /** Orders two sibling addresses the way `list` does — what `useMarkerRollup` takes. */
  compare(a: NodeAddress, b: NodeAddress): number
  /** An entry's parent; `null` at the top, for an unknown address, and always with `flat`. */
  parentOf(address: NodeAddress): NodeAddress | null
  /**
   * Swap the entries. Call the tree's `invalidateItem` or `refresh` after. A
   * roll-up built on `compare` and `parentOf` re-reads them only when its
   * markers map is replaced, so replace that too.
   */
  replace(entries: readonly StaticEntry[]): void
}

// Default options on purpose: `numeric` or `sensitivity` take the engine off
// its fast path, about 600 ns per comparison against 22 ns.
const collator = new Intl.Collator()

/**
 * Containers first, then by label with the default `Intl.Collator`: a static
 * source's default sibling order. A host source that sorts its own pages with
 * it lists in the same order as a static source over the same nodes.
 *
 * @experimental
 */
export function compareKindThenLabel(
  a: Pick<StaticEntry, 'kind' | 'label'>,
  b: Pick<StaticEntry, 'kind' | 'label'>,
): number {
  const ka = a.kind === 'container' ? 0 : 1
  const kb = b.kind === 'container' ? 0 : 1
  if (ka !== kb) return ka - kb
  // The plain comparison breaks any collator tie, so the order of two
  // different labels never depends on input order.
  return collator.compare(a.label, b.label) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)
}

interface Index {
  /** The entries in input order, each address once (the first wins). */
  entries: StaticEntry[]
  byAddress: Map<NodeAddress, StaticEntry>
  /** Container address (`null` for the top) → its children, unsorted until listed. */
  children: Map<NodeAddress | null, StaticEntry[]>
  /** Container address → its listed nodes, sorted and built once. */
  listed: Map<NodeAddress | null, TreeNode[]>
  /** Input position, for `compare: 'input'` and for ties. Built on the first use. */
  order: Map<NodeAddress, number> | null
  flat: TreeNode[] | null
}

function indexOf(input: readonly StaticEntry[]): Index {
  const entries: StaticEntry[] = []
  const byAddress = new Map<NodeAddress, StaticEntry>()
  const children = new Map<NodeAddress | null, StaticEntry[]>()
  for (const entry of input) {
    // A repeated address would give the pane two rows with one key.
    if (byAddress.has(entry.address)) continue
    entries.push(entry)
    byAddress.set(entry.address, entry)
    const list = children.get(entry.parent)
    if (list) list.push(entry)
    else children.set(entry.parent, [entry])
  }
  return { entries, byAddress, children, listed: new Map(), order: null, flat: null }
}

/**
 * A source over in-memory entries: one page per folder, never truncated. Each folder sorts on first list.
 *
 * @experimental
 */
export function defineStaticSource<Item extends ScopeTarget = ScopeTarget, T = unknown>(
  id: string,
  entries: readonly StaticEntry[],
  options: StaticSourceOptions = {},
): StaticSource<Item, T> {
  let index = indexOf(entries)

  function inputOrder(): Map<NodeAddress, number> {
    return (index.order ??= new Map(index.entries.map((entry, i) => [entry.address, i])))
  }

  const compareInput = (a: StaticEntry, b: StaticEntry) =>
    inputOrder().get(a.address)! - inputOrder().get(b.address)!

  // A flat list shows input order, so it compares in input order too.
  const byInput = options.compare === 'input' || options.flat === true
  const siblingOrder =
    byInput || options.compare === 'input'
      ? compareInput
      : (options.compare ?? compareKindThenLabel)

  function nodeOf(entry: StaticEntry, label: string, parent: NodeAddress | null): TreeNode {
    return {
      address: entry.address,
      parent,
      label,
      kind: entry.kind,
      hasChildren: entry.kind === 'container' && index.children.has(entry.address),
    }
  }

  function listFlat(): TreeNode[] {
    if (index.flat) return index.flat
    const out: TreeNode[] = []
    for (const entry of index.entries) {
      if (entry.kind === 'leaf') out.push(nodeOf(entry, entry.address, null))
    }
    return (index.flat = out)
  }

  function listChildren(parent: NodeAddress | null): TreeNode[] {
    const cached = index.listed.get(parent)
    if (cached) return cached
    const kids = [...(index.children.get(parent) ?? [])]
    if (!byInput) kids.sort(siblingOrder)
    const nodes = kids.map((entry) => nodeOf(entry, entry.label, entry.parent))
    index.listed.set(parent, nodes)
    return nodes
  }

  const source = defineNodeSource<Item, T>({
    id,
    // Not awaited inside: the page is built synchronously, so a caller timing
    // `list` times the work.
    list: ({ parent }) =>
      Promise.resolve({
        nodes: options.flat ? (parent === null ? listFlat() : []) : listChildren(parent),
        truncated: false,
        cursor: null,
      }),
  })

  return {
    ...source,
    compare(a, b) {
      const ea = index.byAddress.get(a)
      const eb = index.byAddress.get(b)
      if (!ea || !eb) return a < b ? -1 : a > b ? 1 : 0
      // The list's sort is stable, so siblings that tie show in input order.
      return siblingOrder(ea, eb) || compareInput(ea, eb)
    },
    parentOf: (address) => (options.flat ? null : (index.byAddress.get(address)?.parent ?? null)),
    replace(next) {
      index = indexOf(next)
    },
  }
}

/**
 * The folder above a `/`-separated path, or `null` at the top: the
 * `parentOf` that `useMarkerRollup` takes for path addresses. With
 * {@link entriesFromPaths}, the only places this package splits a path; the
 * caller opts in by calling them.
 *
 * @experimental
 */
export function parentOfPath(path: string): string | null {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? null : path.slice(0, cut)
}

const labelOf = (path: string, parent: string | null) =>
  parent === null ? path || '/' : path.slice(parent.length + 1)

/**
 * Entries from `/`-separated paths, with each folder derived once and placed
 * before its first child. A path that is also another path's folder is a
 * container; a repeated path is dropped. Absolute paths share one top folder,
 * with an empty address and the label `/`.
 *
 * @experimental
 */
export function entriesFromPaths(paths: Iterable<string>): StaticEntry[] {
  const out: StaticEntry[] = []
  const at = new Map<string, number>()

  /** Add `folder` and any missing ancestors, top first. */
  function ensureFolder(folder: string): void {
    const existing = at.get(folder)
    if (existing !== undefined) {
      const entry = out[existing]!
      if (entry.kind === 'leaf') out[existing] = { ...entry, kind: 'container' }
      return
    }
    const parent = parentOfPath(folder)
    if (parent !== null) ensureFolder(parent)
    at.set(folder, out.length)
    out.push({ address: folder, parent, label: labelOf(folder, parent), kind: 'container' })
  }

  for (const path of paths) {
    if (at.has(path)) continue
    const parent = parentOfPath(path)
    if (parent !== null) ensureFolder(parent)
    at.set(path, out.length)
    out.push({ address: path, parent, label: labelOf(path, parent), kind: 'leaf' })
  }
  return out
}

/**
 * A node of a nested tree. `children`, even empty, makes it a container.
 *
 * @experimental
 */
export interface NestedNode {
  key: NodeAddress
  label: string
  children?: readonly NestedNode[]
}

/**
 * Entries from a nested tree, depth first, each parent before its children.
 * The addresses are the node keys. Pass `compare: 'input'` to
 * {@link defineStaticSource} to keep the order given.
 *
 * @experimental
 */
export function entriesFromTree(nodes: readonly NestedNode[]): StaticEntry[] {
  const out: StaticEntry[] = []
  function visit(level: readonly NestedNode[], parent: NodeAddress | null): void {
    for (const node of level) {
      out.push({
        address: node.key,
        parent,
        label: node.label,
        kind: node.children ? 'container' : 'leaf',
      })
      if (node.children) visit(node.children, node.key)
    }
  }
  visit(nodes, null)
  return out
}
