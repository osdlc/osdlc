/**
 * `useNodeTree` — a lazily-expanding tree over an opaque, paged node source.
 *
 * The model behind a browse column. It knows three things and no more: that
 * nodes have opaque addresses, that a container may or may not have children,
 * and that a page of children may not be all of them. Everything else — what a
 * node is, where it lives, how to fetch one — arrives through a
 * {@link NodeSource} the host supplies.
 *
 * # Addresses are opaque
 *
 * A {@link NodeAddress} is a string this file never splits, joins, compares for
 * prefixes, or interprets. A page's nodes go under the container the page was
 * asked for, so placing a child never takes its address apart, and
 * {@link TreeNode.parent} names the container for a host that needs it. Every
 * row that refers to a branch carries that branch's address as a field
 * ({@link TreeRow.parent}), so no code path ever has to recover an address by
 * taking a key apart.
 *
 * # Lazy expansion
 *
 * A disclosure triangle is drawn from {@link TreeNode.hasChildren} — a boolean
 * the store answers cheaply — never from having enumerated the subtree. A
 * branch is fetched the first time it is opened and cached after that, and a
 * container that says it has no children costs no call at all. Nothing here
 * ever asks for more than one level.
 *
 * # Truncation is visible, never silent
 *
 * A {@link NodePage} that says `truncated` produces a `more` row carrying how
 * many are on screen and, when the source knows it, how many there are. That
 * row is the only way to reach the rest, so a partially-loaded container cannot
 * look complete.
 *
 * # The root level goes through the fan-out seam
 *
 * With N items in scope there are N roots, and turning one logical read into N
 * calls is what `useScopedRead` is for, so the root level is a
 * {@link ScopedCommand} and this file hand-rolls no loop. Partial failure,
 * stale-run discard and empty-scope-reads-nothing all come from there.
 *
 * Expansions do not go through it: expanding one branch is a single-item read
 * against one already-known scope item, not a fan-out; routing it through a
 * whole-scope seam would issue N-1 calls nobody asked for.
 */
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowReactive,
  shallowRef,
  toValue,
  triggerRef,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import {
  scopeSignature,
  useScopedRead,
  type ScopedCommand,
  type ScopedReadFailure,
  type ScopeTarget,
} from './useScopedRead.ts'
import { until } from './until.ts'

/**
 * A node's address inside a scope item. **Opaque**: obtained from a source and
 * handed back to it, never constructed, split or compared for containment.
 */
export type NodeAddress = string

/** A count that says whether it is exact. An estimate claiming exactness is a lie. */
export interface NodeCount {
  value: number
  exact: boolean
}

/**
 * One node, as the tree renders it.
 *
 * `kind` is `container`/`leaf` rather than any storage word: those are the two
 * things a tree distinguishes, and the package is not entitled to assume the
 * source is a filesystem. A host's binding maps its own node types onto them.
 */
export interface TreeNode {
  address: NodeAddress
  /**
   * The address of this node's container, or `null` at the top. For the host:
   * the tree places a node under the container it listed, and does not read this.
   */
  parent: NodeAddress | null
  label: string
  kind: 'container' | 'leaf'
  /** Whether opening this node would show anything. Always present, always cheap. */
  hasChildren: boolean
  /** Opt-in, and may be an estimate — see {@link NodeCount.exact}. */
  childCount?: NodeCount
}

/** One page of a container's children, with the envelope intact. */
export interface NodePage {
  nodes: TreeNode[]
  /** `true` ⇔ {@link cursor} is non-null. A source that disagrees is buggy. */
  truncated: boolean
  /** Opaque continuation token; `null` when this is everything. */
  cursor: string | null
  /** Matches in total, when the source knows. Absent is honest; zero is not. */
  total?: NodeCount
}

/** What a source is told for one page request. */
export interface NodeListContext<Item extends ScopeTarget, T> {
  /** The scope item whose tree this is. */
  item: Item
  /**
   * Which container to list. `null` = the item's own root — which, for an item
   * carrying a `subpath`, is that subpath: the scope entry already narrows the
   * item, so the source resolves `null` against the item it was handed.
   */
  parent: NodeAddress | null
  /** Continue from here. `null` = the first page. */
  cursor: string | null
  transport: T
  signal: AbortSignal
}

/**
 * The host's half: how to get one page of one container's children.
 *
 * One method, because one method is the whole contract. Anything a source needs
 * beyond it (sorting, field selection, filters) belongs in the source's own
 * closure — the tree has no opinion and passes nothing through.
 */
export interface NodeSource<Item extends ScopeTarget = ScopeTarget, T = unknown> {
  /** Stable id; the root command's id is derived from it. */
  id: string
  list(ctx: NodeListContext<Item, T>): Promise<NodePage>
}

/** What a rendered row is. Everything but `node` is chrome the tree owns. */
export type TreeRowRole = 'section' | 'node' | 'more' | 'error' | 'empty'

/** One rendered row. The pane renders these in order and knows nothing else. */
export interface TreeRow<Item extends ScopeTarget = ScopeTarget> {
  /** Stable render key. Opaque — built here, never taken apart. */
  key: string
  role: TreeRowRole
  /** The scope item this row belongs to. */
  item: Item
  scopeId: string
  /** Indent level. A scope item's own roots are 0, as is its section header. */
  depth: number
  /**
   * The branch this row sits in — the address of its container, `null` at the
   * item's root. Carried as a field so `loadMore` never has to recover it.
   */
  parent: NodeAddress | null
  /** What to show. For a `node` row it is the node's label. */
  label: string
  /** Present on `node` rows only. */
  node?: TreeNode
  /** `node` rows on a container: is it open? Absent on a leaf. */
  expanded?: boolean
  /**
   * A fetch for this row's own branch is in flight. On a `node` row only while
   * the branch is not yet loaded: a re-read of a loaded branch does not set it.
   */
  loading?: boolean
  /** `more` rows: how many children are on screen. */
  shown?: number
  /** `more` rows: how many there are, when the source knows. */
  total?: NodeCount
  /** `error` rows: what went wrong, in the source's own words. */
  message?: string
}

/** Per-branch cache entry. Keyed by {@link branchKey}. */
interface Branch {
  /** Which scope item this branch belongs to — the delta watcher's filter.
   * Carried as a field because the key is opaque and never split. */
  scopeId: string
  nodes: TreeNode[]
  cursor: string | null
  truncated: boolean
  total?: NodeCount
  loading: boolean
  loaded: boolean
  error?: string
}

/**
 * Branch identity: scope item + container address.
 *
 * The `\u0000` separator is the device `scopeSignature` uses, for the same
 * reason — neither half can contain it, so two different pairs do not
 * collide into one key. The item's root (`null`) has no separator, which keeps
 * it apart from a node at the address `''`: the top folder of absolute paths.
 * It is a key, and nothing splits it back apart; every consumer that needs the
 * address has it as a field instead.
 */
export function branchKey(scopeId: string, parent: NodeAddress | null): string {
  return parent === null ? scopeId : `${scopeId}\u0000${parent}`
}

function asMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

const EMPTY_BRANCH: Branch = {
  scopeId: '',
  nodes: [],
  cursor: null,
  truncated: false,
  loading: false,
  loaded: false,
}

/**
 * `loaded` alone is not a cache hit: a branch whose last fetch threw is written
 * back loaded-with-an-error, and reaching it again is a request to retry.
 */
function isCacheHit(branch: Branch | undefined): boolean {
  return branch?.loaded === true && branch.error === undefined
}

/**
 * Options for {@link useNodeTree}.
 */
export interface UseNodeTreeOptions<T> {
  /**
   * Transport handed to the source. Required — this package knows no host.
   * Read from the options object for every read, so a getter can swap it.
   */
  transport: T
  /** Read on creation and on every scope change. Default `true`. */
  immediate?: boolean
  /**
   * When to draw per-scope-item headers. `'auto'` (the default, `true`'s
   * spelling) draws them only when the scope holds more than one item —
   * with two roots and no header the two trees run together. `'always'`
   * draws a header even for a single item (a host whose section carries
   * identity, like a scope item name); `false` never draws one.
   */
  sections?: boolean | 'auto' | 'always'
}

/**
 * What {@link useNodeTree} returns: the flattened rows, and the calls that change what they show.
 */
export interface UseNodeTree<Item extends ScopeTarget = ScopeTarget> {
  /** The flattened, ordered rows to render. The whole view model. */
  rows: ComputedRef<TreeRow<Item>[]>
  /** Whether headers are being drawn — see {@link UseNodeTreeOptions.sections}. */
  sectioned: ComputedRef<boolean>
  /**
   * A fan-out run over the roots is in flight. The direct re-read of a root
   * that `invalidate` or `invalidateItem` starts does not set it.
   */
  pending: Ref<boolean>
  /**
   * A root-level read has completed for the current scope and its result is
   * still cached — false again from the moment {@link refresh} drops the
   * caches until the replacement lands, so a host gating a skeleton on
   * `pending && !settled` covers a refresh too.
   */
  settled: ComputedRef<boolean>
  /**
   * Scope items whose root read failed on the last completed fan-out run — the
   * seam's own verdict, for a host that wants a banner. Rendering does not read
   * it: every failure, root or branch, rides its own `error` row in
   * {@link rows}, and a direct `invalidate` refetch updates those rows without
   * touching this list.
   */
  failures: Ref<ScopedReadFailure<Item>[]>
  /** Is this row's container open? */
  isExpanded(row: TreeRow<Item>): boolean
  /** Open or close a container, fetching its first page the first time it opens. */
  toggle(row: TreeRow<Item>): Promise<void>
  /** Append the next page to a truncated branch. */
  loadMore(row: TreeRow<Item>): Promise<void>
  /** Drop every cached branch and re-read the roots and every open branch. */
  refresh(): Promise<void>
  /** Close everything. Cached pages survive, so re-opening costs no call. */
  collapseAll(): void
  /**
   * Expand every address in `chain` (an ancestor chain the consumer computed —
   * address arithmetic never happens here) and load what is not yet loaded,
   * waiting for any direct read of the chain or of the item's root already in
   * flight, and for a direct read that replaces it meanwhile. Marks happen
   * synchronously, so a scope change mid-chain wins; fetches run in parallel.
   * An item no longer in scope opens nothing. `hasChildren` is never consulted
   * — the chain is derived from a path known to exist, and a stale `false` must
   * not break a reveal.
   * Resolves to the addresses it opened that were closed, so a host can
   * close them again with {@link collapse}.
   */
  expandChain(item: Item, chain: readonly NodeAddress[]): Promise<NodeAddress[]>
  /** Close these containers of one item. Cached pages survive, as with {@link collapseAll}. */
  collapse(item: Item, addresses: readonly NodeAddress[]): void
  /**
   * Mark one branch's cached page stale. A visible branch (the item's root, or
   * currently expanded) is re-read at once and keeps its rows until the
   * replacement lands. A hidden one is dropped, and its next open reads.
   */
  invalidate(item: Item, parent: NodeAddress | null): Promise<void>
  /**
   * Re-read one item's root and every branch still expanded, keeping their
   * rows until the replacements land, and drop its closed branches — the
   * coarse form, for a caller that knows the item changed but not where.
   */
  invalidateItem(item: Item): Promise<void>
}

/** Identity helper — gives TypeScript something to infer `Item`/`T` from. */
export function defineNodeSource<Item extends ScopeTarget = ScopeTarget, T = unknown>(
  source: NodeSource<Item, T>,
): NodeSource<Item, T> {
  return source
}

/**
 * Build a tree over `source` for every item in `scope`. See the module docs for
 * what is lazy, what is fanned out, and what truncation looks like.
 */
export function useNodeTree<Item extends ScopeTarget = ScopeTarget, T = unknown>(
  source: NodeSource<Item, T>,
  scope: MaybeRefOrGetter<readonly Item[]>,
  options: UseNodeTreeOptions<T>,
): UseNodeTree<Item> {
  // A shallowRef over a plain Map, triggered by hand: branch values are
  // replaced wholesale on every write, so deep reactivity would only cost
  // proxies on every cached node.
  const branches = shallowRef(new Map<string, Branch>())
  // Key → the (item, address) pair the key was built from. A Map rather than a
  // Set because `refresh` refetches every open branch, and the key is opaque —
  // the fields ride as the value instead of being recovered from the key.
  const expanded = shallowReactive(new Map<string, { item: Item; address: NodeAddress }>())
  // One controller per scope item for direct (non-root) fetches. A scope change
  // aborts only the items that left, so an unchanged item keeps its in-flight
  // reads along with its branches. Root fetches get their signal from
  // `useScopedRead`.
  const controllers = new Map<string, AbortController>()
  // `refresh` drops every cached branch before the replacement reads land, so
  // for that window the seam's `settled` describes a run whose results this
  // tree has already thrown away. A count, not a flag: two overlapping
  // refreshes must not have the first one to finish declare the tree settled.
  const refreshesInFlight = ref(0)
  // Per-branch write generation, restamped whenever `invalidate`/`invalidateItem`
  // drops an entry or marks it stale. A fetch already in flight when that
  // happened is answering a question that has since been asked again, so it
  // discards its page rather than overwriting the replacement. `scopeId` rides
  // alongside the stamp so the delta watcher can prune it — the key is
  // opaque and is never split back apart.
  //
  // The stamps come from one counter for the whole tree, so they only ever
  // grow: a stamp written after a scoped root read started is always greater
  // than the one that read recorded, even across a prune that reset the key.
  const generations = new Map<string, { scopeId: string; count: number }>()
  let drops = 0
  // A scoped root read's outcome (the page it returned, or the error it threw)
  // → the root branch's generation when that read started. Keyed per read, not
  // per item: the next run can start before the root watcher has written the
  // last one. A read whose root was marked stale (and so re-read directly)
  // since it started is older than what the cache holds, and writes nothing.
  const rootReadGeneration = new WeakMap<object, number>()

  function generationOf(key: string): number {
    return generations.get(key)?.count ?? 0
  }

  /** Drop one branch and invalidate any write still in flight against it. */
  function dropBranch(scopeId: string, key: string): void {
    branches.value.delete(key)
    drops += 1
    generations.set(key, { scopeId, count: drops })
  }

  /** This item's live controller, replacing one that has already aborted. */
  function controllerFor(scopeId: string): AbortController {
    const existing = controllers.get(scopeId)
    if (existing !== undefined && !existing.signal.aborted) return existing
    const fresh = new AbortController()
    controllers.set(scopeId, fresh)
    return fresh
  }

  function abortAll(): void {
    for (const each of controllers.values()) each.abort()
    controllers.clear()
  }

  function writeBranch(key: string, branch: Branch): void {
    branches.value.set(key, branch)
    triggerRef(branches)
  }

  function resolveTransport(): T {
    return options.transport
  }

  /**
   * The root level as a scoped command. `Row` is a whole {@link NodePage}
   * rather than a node, deliberately: the envelope is the part that must not be
   * lost on the way through, and one page per scope item is exactly one row per
   * scope item.
   */
  const rootCommand: ScopedCommand<NodePage, Item, T> = {
    id: `${source.id}.roots`,
    async read({ item, transport, signal }) {
      const generation = generationOf(branchKey(item.id, null))
      try {
        // Copied, so the key is this read's own even when a source hands
        // back the same page object twice.
        const page = {
          ...(await source.list({ item, parent: null, cursor: null, transport, signal })),
        }
        rootReadGeneration.set(page, generation)
        return [page]
      } catch (thrown) {
        // The seam's own normalisation, done here so the key is the object
        // that reaches `failures`.
        const error = thrown instanceof Error ? thrown : new Error(String(thrown))
        rootReadGeneration.set(error, generation)
        throw error
      }
    },
  }

  const roots = useScopedRead<NodePage, Item, T>(rootCommand, scope, {
    // Read per run, as `fetchPage` reads it per call.
    get transport() {
      return resolveTransport()
    },
    ...(options.immediate === undefined ? {} : { immediate: options.immediate }),
  })

  // Both halves of a completed run land in the same branch cache every
  // expansion uses, so a root failure is a branch failure — which is what lets
  // a later direct refetch clear it. `roots.rows` and `roots.failures` are
  // written together at the end of a run, so one watcher over the pair fires
  // once per run and covers every scope item.
  const stopRoots = watch(
    [roots.rows, roots.failures],
    ([list, failed]) => {
      // A direct refetch owns the branch while it is in flight: its answer is
      // newer than this run's, and overwriting the entry would both strand that
      // fetch's `loading` flag and let its late write clobber this page. One
      // that started after this run's read did and has already landed is newer too.
      const superseded = (scopeId: string, outcome: object): boolean =>
        branchOf(scopeId, null).loading ||
        generationOf(branchKey(scopeId, null)) > (rootReadGeneration.get(outcome) ?? 0)
      for (const tagged of list) {
        const key = branchKey(tagged.scopeId, null)
        if (superseded(tagged.scopeId, tagged.row)) continue
        writeBranch(key, {
          scopeId: tagged.scopeId,
          nodes: tagged.row.nodes,
          cursor: tagged.row.cursor,
          truncated: tagged.row.truncated,
          ...(tagged.row.total === undefined ? {} : { total: tagged.row.total }),
          loading: false,
          loaded: true,
        })
      }
      for (const failure of failed) {
        const key = branchKey(failure.scopeId, null)
        const before = branchOf(failure.scopeId, null)
        if (superseded(failure.scopeId, failure.error)) continue
        writeBranch(key, {
          ...before,
          scopeId: failure.scopeId,
          loading: false,
          loaded: true,
          error: failure.error.message,
        })
      }
    },
    { immediate: true },
  )

  /** One item's own signature — the retention key for the delta watcher. */
  function itemSignature(item: ScopeTarget): string {
    return scopeSignature([item])
  }

  // The previous per-item signatures, so a scope change can tell an unchanged
  // item from one whose subpath moved under the same id (a pin): the latter's
  // addresses are rooted elsewhere now, and its cache is garbage.
  let knownItems = new Map<string, string>(
    toValue(scope).map((item) => [item.id, itemSignature(item)]),
  )

  // A scope change drops caches for items that left (or whose subpath moved) —
  // and only those. An unchanged item keeps its branches and its expansion, so
  // adding an item does not collapse every other item's open branches. The
  // seam still refetches every root; surviving branches are kept, not trusted:
  // the fresh root page overwrites the cached one when it lands.
  const stopScope = watch(
    () => scopeSignature(toValue(scope)),
    () => {
      const items = toValue(scope)
      const next = new Map(items.map((item) => [item.id, itemSignature(item)]))
      // Captured, not read through `knownItems`: the reassignment below happens
      // before either loop runs, and comparing `next` against itself would make
      // the subpath half of the test vacuously true.
      const previous = knownItems
      const survives = (scopeId: string): boolean => {
        const now = next.get(scopeId)
        return now !== undefined && previous.get(scopeId) === now
      }
      knownItems = next

      for (const [scopeId, each] of controllers) {
        if (survives(scopeId)) continue
        each.abort()
        controllers.delete(scopeId)
      }
      const kept = new Map<string, Branch>()
      for (const [key, branch] of branches.value) {
        if (survives(branch.scopeId)) kept.set(key, branch)
      }
      branches.value = kept
      for (const [key, entry] of expanded) {
        if (!survives(entry.item.id)) expanded.delete(key)
      }
      // A departed item's in-flight fetches were aborted just above, so their
      // generations guard nothing any more. An item still in scope keeps its
      // counters: the seam's new run may already have read them.
      for (const [key, entry] of generations) {
        if (!next.has(entry.scopeId)) generations.delete(key)
      }
    },
  )

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopRoots()
      stopScope()
      abortAll()
    })
  }

  function branchOf(scopeId: string, parent: NodeAddress | null): Branch {
    return branches.value.get(branchKey(scopeId, parent)) ?? EMPTY_BRANCH
  }

  /**
   * Fetch one page into a branch. `cursor === null` replaces; else appends. A
   * branch already loading is left to the fetch in flight, and this resolves
   * at once; a caller that must wait for that one uses `landed`.
   */
  function fetchInto(item: Item, parent: NodeAddress | null, cursor: string | null): Promise<void> {
    const key = branchKey(item.id, parent)
    if (branches.value.get(key)?.loading) return Promise.resolve()
    return fetchPage(item, parent, cursor, key)
  }

  /**
   * Resolve once no direct read is filling this branch. It watches the branch
   * rather than one read's promise: a read that was replaced may never settle,
   * and the one that replaced it is waited for.
   */
  function landed(key: string): Promise<void> {
    return until(() => branches.value.get(key)?.loading !== true).done
  }

  async function fetchPage(
    item: Item,
    parent: NodeAddress | null,
    cursor: string | null,
    key: string,
  ): Promise<void> {
    const before = branches.value.get(key) ?? EMPTY_BRANCH
    const generation = generationOf(key)
    // `marked` is kept by reference — it is this fetch's identity in the
    // cache, the one `settleAborted` below matches on.
    //
    // `error` is dropped from the carried fields rather than set to
    // `undefined`: the point is to clear a previous failure. Optional under
    // exactOptionalPropertyTypes means absent, not present-and-undefined, so
    // the stale one has to be destructured away instead of overwritten.
    const { error: _cleared, ...carried } = before
    // A retry of a branch whose read failed (it was written loaded-with-an-
    // error) is a load again, not a re-read: it is written not-`loaded`, so
    // its row says `loading` and no "empty" row renders while it is out.
    // A `loadMore` retry keeps its pages and its `more` row, so it stays as
    // it was.
    const retrying = before.error !== undefined && cursor === null
    const marked: Branch = {
      ...carried,
      scopeId: item.id,
      loading: true,
      ...(retrying ? { loaded: false } : {}),
    }
    writeBranch(key, marked)
    const signal = controllerFor(item.id).signal
    try {
      const page = await source.list({
        item,
        parent,
        cursor,
        transport: resolveTransport(),
        signal,
      })
      // This item left the scope, or `refresh` dropped the caches, while we
      // waited. A branch this fetch left `loading` must not stay stuck there.
      if (signal.aborted) {
        settleAborted(key, marked)
        return
      }
      // Invalidated while we waited: this page is older than the entry's
      // current generation, and a newer read owns the key.
      if (generationOf(key) !== generation) return
      const kept = cursor === null ? [] : (branches.value.get(key)?.nodes ?? before.nodes)
      writeBranch(key, {
        scopeId: item.id,
        nodes: [...kept, ...page.nodes],
        cursor: page.cursor,
        truncated: page.truncated,
        ...(page.total === undefined ? {} : { total: page.total }),
        loading: false,
        loaded: true,
      })
    } catch (error) {
      if (signal.aborted) {
        settleAborted(key, marked)
        return
      }
      if (generationOf(key) !== generation) return
      writeBranch(key, {
        ...(branches.value.get(key) ?? before),
        loading: false,
        loaded: true,
        error: asMessage(error),
      })
    }
  }

  /**
   * Clear a surviving branch's `loading` flag after its fetch was aborted. A
   * newer fetch that replaced the entry owns the flag and is still in flight,
   * so only the object this fetch wrote is settled.
   */
  function settleAborted(key: string, mine: Branch): void {
    if (branches.value.get(key) === mine) writeBranch(key, { ...mine, loading: false })
  }

  const settled = computed(() => roots.settled.value && refreshesInFlight.value === 0)

  const sectioned = computed(() => {
    if (options.sections === false) return false
    if (options.sections === 'always') return toValue(scope).length > 0
    return toValue(scope).length > 1
  })

  /** Depth-first emit of one branch and every open branch under it. */
  function emit(item: Item, parent: NodeAddress | null, depth: number, out: TreeRow<Item>[]): void {
    const branch = branchOf(item.id, parent)
    for (const node of branch.nodes) {
      const key = branchKey(item.id, node.address)
      const isOpen = expanded.has(key)
      const child = branches.value.get(key)
      out.push({
        key: `node\u0001${key}`,
        role: 'node',
        item,
        scopeId: item.id,
        depth,
        parent,
        label: node.label,
        node,
        ...(node.kind === 'container' ? { expanded: isOpen } : {}),
        // A re-read of a branch already on screen is not a load: its rows
        // stay, so its row does not say `loading`.
        ...(child?.loading && !child.loaded ? { loading: true } : {}),
      })
      if (node.kind !== 'container' || !isOpen) continue
      emit(item, node.address, depth + 1, out)
      // Not while a load or a retry is in flight (neither is `loaded`), and
      // never beside a `more` row. A re-read keeps the row, as it keeps nodes.
      if (
        child?.loaded &&
        !child.truncated &&
        child.nodes.length === 0 &&
        child.error === undefined
      ) {
        out.push({
          key: `empty\u0001${key}`,
          role: 'empty',
          item,
          scopeId: item.id,
          depth: depth + 1,
          parent: node.address,
          label: 'Nothing here',
        })
      }
    }
    // The error row belongs to the branch, not to the parent's loop, so the
    // pages that landed stay above it and the `more` retry stays below it.
    if (branch.error !== undefined) {
      out.push({
        key: `error\u0001${branchKey(item.id, parent)}`,
        role: 'error',
        item,
        scopeId: item.id,
        depth,
        parent,
        label: branch.error,
        message: branch.error,
      })
    }
    // Emitted from the branch's own envelope, so a branch that is missing
    // children cannot render as if it were whole.
    if (branch.truncated) {
      out.push({
        key: `more\u0001${branchKey(item.id, parent)}`,
        role: 'more',
        item,
        scopeId: item.id,
        depth,
        parent,
        label: 'Load more',
        shown: branch.nodes.length,
        ...(branch.total === undefined ? {} : { total: branch.total }),
        ...(branch.loading ? { loading: true } : {}),
      })
    }
  }

  const rows = computed<TreeRow<Item>[]>(() => {
    const items = toValue(scope)
    const out: TreeRow<Item>[] = []
    for (const item of items) {
      if (sectioned.value) {
        out.push({
          key: `section\u0001${item.id}`,
          role: 'section',
          item,
          scopeId: item.id,
          depth: 0,
          parent: null,
          label: item.id,
        })
      }

      // A root failure rides its item's own root branch, so `emit` draws it
      // beside the nodes that landed.
      const before = out.length
      emit(item, null, 0, out)
      // Nothing at all under this item — distinct from "not read yet" and from
      // "being refreshed", which `settled` reports for the whole tree, and from
      // a direct load of this item's root that has no last listing to keep.
      const root = branchOf(item.id, null)
      if (out.length === before && settled.value && (root.loaded || !root.loading)) {
        out.push({
          key: `empty\u0001${branchKey(item.id, null)}`,
          role: 'empty',
          item,
          scopeId: item.id,
          depth: 0,
          parent: null,
          label: 'Nothing here',
        })
      }
    }
    return out
  })

  function isExpanded(row: TreeRow<Item>): boolean {
    return row.node ? expanded.has(branchKey(row.scopeId, row.node.address)) : false
  }

  async function toggle(row: TreeRow<Item>): Promise<void> {
    const node = row.node
    if (!node || node.kind !== 'container') return
    const key = branchKey(row.scopeId, node.address)
    if (expanded.has(key)) {
      expanded.delete(key)
      return
    }
    expanded.set(key, { item: row.item, address: node.address })
    // `hasChildren` is the whole reason this is cheap: an empty container costs
    // no call, and a full one costs exactly one.
    if (!node.hasChildren) return
    if (isCacheHit(branches.value.get(key))) return
    await fetchInto(row.item, node.address, null)
  }

  async function loadMore(row: TreeRow<Item>): Promise<void> {
    if (row.role !== 'more') return
    const branch = branchOf(row.scopeId, row.parent)
    if (!branch.truncated || branch.cursor === null || branch.loading) return
    await fetchInto(row.item, row.parent, branch.cursor)
  }

  async function refresh(): Promise<void> {
    abortAll()
    branches.value = new Map()
    refreshesInFlight.value += 1
    // Expansion state survives a refresh, so every open branch is refetched
    // alongside the roots. Without this, open branches render blank — nothing
    // loaded, nothing loading, no empty row.
    try {
      await Promise.all([
        roots.refresh(),
        ...[...expanded.values()].map(({ item, address }) => fetchInto(item, address, null)),
      ])
    } finally {
      refreshesInFlight.value -= 1
    }
  }

  function collapseAll(): void {
    expanded.clear()
  }

  async function expandChain(item: Item, chain: readonly NodeAddress[]): Promise<NodeAddress[]> {
    // Marks for an item the scope has dropped would sit unpruned until the
    // next scope change, with fetches nobody shows.
    if (!toValue(scope).some((each) => each.id === item.id)) return []
    const opened: NodeAddress[] = []
    for (const address of chain) {
      const key = branchKey(item.id, address)
      if (!expanded.has(key)) opened.push(address)
      expanded.set(key, { item, address })
      // Left alone when it is already loading: the wait below covers it.
      if (!isCacheHit(branches.value.get(key))) void fetchInto(item, address, null)
    }
    // Every chain page, and the root's: a node the caller has just created is
    // only in the re-read that its `invalidate` started.
    await Promise.all([null, ...chain].map((address) => landed(branchKey(item.id, address))))
    return opened
  }

  function collapse(item: Item, addresses: readonly NodeAddress[]): void {
    for (const address of addresses) expanded.delete(branchKey(item.id, address))
  }

  /**
   * Mark a visible branch stale without dropping it, so its rows stay on
   * screen while the replacement is read. Dropping it would blank the branch,
   * and everything open under it, for a round trip on every change a host
   * reports. The generation bump still fences out a read already on
   * the wire, and clearing that read's `loading` lets the re-read start
   * rather than join it.
   */
  function markStale(scopeId: string, key: string): void {
    drops += 1
    generations.set(key, { scopeId, count: drops })
    const before = branches.value.get(key)
    if (before?.loading) branches.value.set(key, { ...before, loading: false })
  }

  async function invalidate(item: Item, parent: NodeAddress | null): Promise<void> {
    const key = branchKey(item.id, parent)
    if (parent !== null && !expanded.has(key)) {
      dropBranch(item.id, key)
      triggerRef(branches)
      return
    }
    markStale(item.id, key)
    await fetchInto(item, parent, null)
  }

  async function invalidateItem(item: Item): Promise<void> {
    const rootKey = branchKey(item.id, null)
    const reopen = [...expanded.values()].filter((entry) => entry.item.id === item.id)
    const visible = new Set(reopen.map(({ address }) => branchKey(item.id, address)))
    // The root is marked even when uncached, so a first fan-out run still in
    // flight sees the generation move and skips its older page.
    markStale(item.id, rootKey)
    for (const [key, branch] of branches.value) {
      if (branch.scopeId !== item.id || key === rootKey) continue
      if (visible.has(key)) markStale(item.id, key)
      else dropBranch(item.id, key)
    }
    triggerRef(branches)
    await Promise.all([
      fetchInto(item, null, null),
      ...reopen.map(({ address }) => fetchInto(item, address, null)),
    ])
  }

  return {
    rows,
    sectioned,
    pending: roots.pending,
    settled,
    failures: roots.failures,
    isExpanded,
    toggle,
    loadMore,
    refresh,
    collapseAll,
    expandChain,
    collapse,
    invalidate,
    invalidateItem,
  }
}
