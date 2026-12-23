/**
 * The narrowing: which ONE scope item a view is showing.
 *
 * A deliberate sibling of `useSubFunction.ts`. The argument for keeping a
 * selection in the URL instead of in a store is made once, in that file's
 * *"# Selection lives in the URL"* section, and this is the same argument on
 * the other axis — `?scopeItem=<id>` on the view's own route, deep-linkable,
 * reload-stable, and readable by chrome that would otherwise have to subscribe
 * to yet another piece of shell state.
 *
 * Absence is the default here too: no `?scopeItem=` ⇒ the first item in scope.
 * An id that is not in the list is not an error — it falls back the same way,
 * so a link outliving the scope that produced it still opens on something real.
 *
 * # One writer, by construction
 *
 * Nothing here hands back writable state. {@link useViewScopeItem} is a
 * computed over the route and a list, and {@link useViewScopeItemNavigation}'s
 * `select` is the only function in the frame that puts the key ON a route. A
 * view keeping its own `ref` beside this one would be holding an answer the URL
 * never hears about; a second `watchEffect` writing the key would race the
 * first, and two `router.replace` calls in one tick leave the earlier one
 * silently cancelled. The carry a sub-function switch applies —
 * `useSubFunction.ts`'s `carriedModuleQuery` — looks like a second writer and
 * is not one: it is a pure read of the current route, so a destination built
 * from it carries the values the route already had and cannot invent
 * different ones.
 */
import { computed, type ComputedRef } from 'vue'
import { useActiveScope } from './useActiveScope'
import type { ScopeItem } from './useScopeSelection'

/**
 * The query key a view's narrowing is mirrored into.
 *
 * @experimental
 */
export const SCOPE_ITEM_QUERY = 'scopeItem'

/**
 * A route query in vue-router's own shape, without importing vue-router.
 *
 * @experimental
 */
export type ViewScopeQuery = Record<string, string | null | (string | null)[]>

/**
 * A `?scopeItem=` value in every shape a route query hands one over in.
 *
 * @experimental
 */
export type RequestedScopeItem = string | null | undefined | (string | null)[]

/**
 * Generic over the item type so a host's own richer item — one that kept the
 * domain object it was projected from — survives the resolution instead of
 * being flattened to `{ id, label }` at the call site.
 *
 * @experimental
 */
export interface ViewScopeItem<T extends ScopeItem = ScopeItem> {
  /** The list the narrowing resolved against, in the host's own order. */
  items: readonly T[]
  /** The request as asked for — read this rather than reaching for `route.query`. */
  requested: string | undefined
  /** What the view shows: the request when it is in {@link items}, else the first. */
  item: T | undefined
}

/** An array-valued query key keeps its first entry; everything else is itself. */
function firstValue(requested: RequestedScopeItem): string | undefined {
  const one = Array.isArray(requested) ? requested[0] : requested
  return one ?? undefined
}

/**
 * The resolution rule, whole: the requested item when it is in the list, else
 * the first. Two branches and no third — an unknown id and an absent one are
 * the same case, deliberately.
 *
 * Pure and exported because more than the picker needs the answer: chrome
 * reporting what a view is pointed at must reach the same item the view drew,
 * and the only way to guarantee that is for both to call this.
 *
 * @experimental
 */
export function resolveViewScopeItem<T extends ScopeItem>(
  requested: RequestedScopeItem,
  items: readonly T[],
): T | undefined {
  const wanted = firstValue(requested)
  return items.find((item) => item.id === wanted) ?? items[0]
}

/**
 * The query a narrowing selection produces, as a pure function so `select` has
 * nothing of its own to get wrong.
 *
 * Selecting the DEFAULT deletes the key rather than writing it. The common URL
 * stays clean, and a shared link then means "the first item in scope" instead
 * of pinning whichever item happened to be first when the sharer copied it.
 *
 * @experimental
 */
export function scopeItemQuery(
  id: string,
  items: readonly ScopeItem[],
  query: ViewScopeQuery,
): ViewScopeQuery {
  const next: ViewScopeQuery = { ...query }
  if (id === items[0]?.id) delete next[SCOPE_ITEM_QUERY]
  else next[SCOPE_ITEM_QUERY] = id
  return next
}

/**
 * What this view is showing.
 *
 * `items` defaults to the host's active scope. Pass an explicit getter when the
 * view resolves against a list of its own — a fixture mode whose ids the host's
 * registry has never heard of still narrows correctly, because the resolution
 * consults nothing but the list it was handed.
 *
 * @experimental
 */
export function useViewScopeItem<T extends ScopeItem = ScopeItem>(
  items?: () => readonly T[],
): ComputedRef<ViewScopeItem<T>> {
  const route = useRoute()
  const active = useActiveScope()
  const list = (items ?? (() => active.value)) as () => readonly T[]
  return computed(() => {
    const resolved = list()
    const requested = route.query[SCOPE_ITEM_QUERY] as RequestedScopeItem
    return {
      items: resolved,
      requested: firstValue(requested),
      item: resolveViewScopeItem(requested, resolved),
    }
  })
}

/**
 * Point this view at one item.
 *
 * `replace`, not `push`, and for the same reason `?fn=`'s own select gives:
 * narrowing inside one view is not a navigation a user expects the back button
 * to unwind one step at a time.
 *
 * @experimental
 */
export function useViewScopeItemNavigation(items?: () => readonly ScopeItem[]) {
  const route = useRoute()
  const router = useRouter()
  const active = useActiveScope()
  const list = items ?? (() => active.value as readonly ScopeItem[])
  return {
    select(id: string) {
      return router.replace({
        path: route.path,
        query: scopeItemQuery(id, list(), route.query),
      })
    },
  }
}
