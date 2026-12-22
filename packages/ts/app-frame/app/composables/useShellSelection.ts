/**
 * The shell selection contract — what this window is currently pointing at.
 *
 * `h-perspective-dock.html` (mocks in
 *
 * names this as the thing the dock implies: *"a selection contract
 * (`{vault, path} | null` broadcast per window)"*. The frame
 * says **scope item**, never a domain noun, so the same contract here is
 * `{ scopeItem, path? }` — the id of one item in the host's scope, plus an
 * optional path inside it.
 *
 * # The four shapes, and why they are derived rather than declared
 *
 * `k-capability-system.html` resolves chrome against a **subject shape**:
 * `Subject = ScopeSet | {vault, path} | Query`. That is three producers for four
 * shapes, because a `{vault}` with no path and a `{vault, path}` are different
 * subjects made of the same record. So the shape is a FUNCTION of the selection
 * rather than a fifth field a caller could set inconsistently:
 *
 *   | selection                  | subject     |
 *   |----------------------------|-------------|
 *   | `null`                     | `scope`     |
 *   | `{ scopeItem }`            | `scopeItem` |
 *   | `{ scopeItem, path }`      | `file`      |
 *   | `{ query }`                | `search`    |
 *
 * **No selection resolves to `scope` — the whole active scope set — not to
 * "nothing".** The shell is always pointing at something, and with nothing
 * drilled into, the thing it is pointing at is the set of items in scope. A
 * capability that serves `scope` therefore resolves with an empty selection,
 * which is how the dock can carry a view's own panels before the user has
 * clicked anything. It is NOT a synonym for an empty scope: an empty scope is
 * still the `scope` subject, holding zero items, and a panel that renders it
 * has to say so itself (`useActiveScope()` is the honest source).
 *
 * # A selection is not a permission
 *
 * Selection state is deliberately dumb: setting it fetches nothing, opens
 * nothing and navigates nowhere. It is a broadcast — the mock's *"click a row
 * in the center and every open panel re-renders against it"* — and every
 * consumer decides for itself what it can say about it.
 *
 * # Staleness is resolved, not watched
 *
 * The scope can change underneath a selection (a scope item is toggled off, a
 * focus is entered, a device goes away). A selection naming an item that is no
 * longer in scope would leave the dock describing something the user cannot see,
 * so {@link useShellSelection} prunes it in the computed rather than in a
 * watcher: derived state, no ordering surprise, and the raw value survives so a
 * re-added item comes back with its selection intact. An empty roster (no
 * active-scope provider, or nothing in scope) has nothing to prune against, so
 * nothing is pruned.
 */
import { computed, reactive, type ComputedRef } from 'vue'
import { useActiveScope } from './useActiveScope'

/**
 * The four subject shapes the shell can be pointing at.
 *
 * The mock's names were `file | vault | vault-set | results`. Two are renamed
 * on the way in, for the reason `IMPLEMENTATION.md` §2b.8 (beside the mocks)
 * gives: the frame never says "vault". A single item is a `scopeItem` (the
 * frame's existing word — see `useScopeSelection.ts`) and the whole set is
 * `scope`. `search` keeps the
 * plan's spelling rather than the mock's `results`.
 *
 * @experimental
 */
export type Subject = 'file' | 'scopeItem' | 'scope' | 'search'

/**
 * Every subject shape, for anything that enumerates them (lab pages, audits).
 *
 * @experimental
 */
export const SUBJECTS: readonly Subject[] = ['file', 'scopeItem', 'scope', 'search']

/**
 * A selection inside the host's scope: one item, optionally one path within it.
 *
 * @experimental
 */
export interface ScopeItemSelection {
  /** A `ScopeItem.id` — in a host, a minted registry id. */
  scopeItem: string
  /** A path INSIDE that item. Absent = the item itself is the subject. */
  path?: string
}

/**
 * A selection that is a query rather than a place.
 *
 * @experimental
 */
export interface QuerySelection {
  query: string
}

/**
 * What the window is pointing at. `null` = nothing drilled into.
 *
 * @experimental
 */
export type ShellSelection = ScopeItemSelection | QuerySelection | null

/**
 * Narrowing helper — a query selection carries no scope item.
 *
 * @experimental
 */
export function isQuerySelection(selection: ShellSelection): selection is QuerySelection {
  return selection !== null && 'query' in selection
}

/**
 * Narrowing helper — an item selection names a scope item.
 *
 * @experimental
 */
export function isScopeItemSelection(selection: ShellSelection): selection is ScopeItemSelection {
  return selection !== null && 'scopeItem' in selection
}

/**
 * The subject shape a selection resolves to. Pure, so the rule can be tested
 * and reused without the store — and so there is exactly one copy of it.
 *
 * @experimental
 */
export function subjectOf(selection: ShellSelection): Subject {
  if (selection === null) return 'scope'
  if (isQuerySelection(selection)) return 'search'
  return selection.path === undefined ? 'scopeItem' : 'file'
}

// SPA-only singleton, matching every other registry in the frame. One window,
// one selection — which is exactly what the mock means by "broadcast per
// window": a second window is a second app instance with its own module state.
const state = reactive<{ selection: ShellSelection }>({ selection: null })

/**
 * Publish a selection. Copied on the way in, so a caller holding a reactive row
 * object cannot mutate the shell's selection out from under the dock.
 *
 * @experimental
 */
export function setShellSelection(selection: ShellSelection): void {
  if (selection === null) state.selection = null
  else if (isQuerySelection(selection)) state.selection = { query: selection.query }
  else
    state.selection = {
      scopeItem: selection.scopeItem,
      ...(selection.path === undefined ? {} : { path: selection.path }),
    }
}

/**
 * Select one scope item, or a path inside it. The everyday call.
 *
 * @experimental
 */
export function selectScopeItem(scopeItem: string, path?: string): void {
  setShellSelection({ scopeItem, ...(path === undefined ? {} : { path }) })
}

/**
 * Select a query.
 *
 * @experimental
 */
export function selectQuery(query: string): void {
  setShellSelection({ query })
}

/**
 * Back to no selection — the `scope` subject.
 *
 * @experimental
 */
export function clearShellSelection(): void {
  state.selection = null
}

/**
 * The raw published selection, before the staleness prune. Exported for tests
 * and for a host that wants to restore a selection when its item comes back;
 * chrome should read {@link useShellSelection} instead.
 *
 * @experimental
 */
export function rawShellSelection(): ShellSelection {
  return state.selection
}

/**
 * The EFFECTIVE selection: what is published, minus an item that has left the
 * scope. See the module docs on why this is a computed rather than a watcher.
 *
 * @experimental
 */
export function useShellSelection(): ComputedRef<ShellSelection> {
  const scope = useActiveScope()
  return computed(() => {
    const selection = state.selection
    if (selection === null || isQuerySelection(selection)) return selection
    const items = scope.value
    // No roster to check against ⇒ nothing to contradict the selection.
    if (items.length === 0) return selection
    return items.some((item) => item.id === selection.scopeItem) ? selection : null
  })
}

/**
 * The subject shape in force — {@link subjectOf} over the effective selection.
 *
 * @experimental
 */
export function useShellSubject(): ComputedRef<Subject> {
  const selection = useShellSelection()
  return computed(() => subjectOf(selection.value))
}
