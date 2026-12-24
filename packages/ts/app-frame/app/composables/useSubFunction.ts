/**
 * Sub-functions — the second level of the experience axis, as centre tabs.
 *
 * The mock's model (`m6-subfunctions.html`, in
 * : an
 * experience either is a single view, or carries a list of functions rendered
 * as tabs across the top of the centre stage. Selecting one does not change
 * experience, so the strip entry stays lit while the tab strip moves underneath
 * it.
 *
 * # Selection lives in the URL
 *
 * `?fn=<id>` on the module's own base route, not in a store. Three reasons, all
 * of which the shell already relies on elsewhere: a palette command can deep-
 * link straight to a function, a reload lands back on it, and the context path
 * can render the leaf segment by reading the route rather than by subscribing
 * to yet another piece of shell state. A switch carries every query key but
 * `?fn=` ({@link carriedModuleQuery}), so a module keeps whatever query keys it
 * owns.
 *
 * Absence is the default: no `?fn=` ⇒ the first declared sub-function.
 *
 * `useViewScopeItem.ts`'s `?scopeItem=` is the same argument on the other axis
 * — which one scope item a view is showing — and rides the same route.
 */
import { computed, type ComputedRef } from 'vue'
import {
  activeModuleId,
  findModule,
  moduleBaseRoute,
  moduleSubFunctions,
  subFunctionRoute,
  type ModuleManifest,
  type SubFunctionDecl,
} from './useContributions'
import type { ViewScopeQuery } from './useViewScopeItem'

/**
 * The query key a sub-function selection is mirrored into.
 *
 * @experimental
 */
export const SUB_FUNCTION_QUERY = 'fn'

/**
 * The query a sub-function switch carries: the route's own, minus `?fn=`.
 *
 * A module's query keys ARE its view state — the narrowing, and whatever else
 * the module encodes beside it. Rebuilding the destination from `fn` alone
 * would reset that view to its defaults on every tab click, which is the whole
 * of the "a module keeps whatever query keys it already owns" promise broken.
 * Only `fn` is dropped, because the destination supplies its own.
 *
 * A pure read of the route, so a destination built from it carries values the
 * route already had and cannot invent a different one. An array-valued key
 * keeps its first entry; a valueless one (`?flag`) keeps its presence.
 *
 * @experimental
 */
export function carriedModuleQuery(route: { query: ViewScopeQuery }): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(route.query)) {
    if (key === SUB_FUNCTION_QUERY) continue
    const value = Array.isArray(raw) ? raw[0] : raw
    if (value === undefined) continue
    out[key] = value ?? ''
  }
  return out
}

/**
 * Where the route points: the module it belongs to, that module's sub-functions
 * and the selected one. {@link useActiveSubFunction} computes it.
 *
 * @experimental
 */
export interface ActiveSubFunction {
  /** The module owning the current route, if any. */
  module: ModuleManifest | undefined
  /** Its sub-functions, ordered. Empty for a single-view module. */
  subFunctions: SubFunctionDecl[]
  /** The selected one: `?fn=` when valid, else the first declared. */
  active: SubFunctionDecl | undefined
  /** True while the route sits on the module's own base route. */
  onBaseRoute: boolean
}

/**
 * The sub-function state for the current route.
 *
 * Resolves the module from the route through the frame's existing
 * `activeModuleId`, so a module that declared an explicit `baseRoute` works
 * without this file knowing about it.
 *
 * @experimental
 */
export function useActiveSubFunction(): ComputedRef<ActiveSubFunction> {
  const route = useRoute()
  return computed(() => {
    const module = findModule(activeModuleId(route.path))
    const subFunctions = moduleSubFunctions(module)
    const requested = route.query[SUB_FUNCTION_QUERY]
    const wanted = Array.isArray(requested) ? requested[0] : requested
    const active = subFunctions.find((fn) => fn.id === wanted) ?? subFunctions[0] ?? undefined
    return {
      module,
      subFunctions,
      active,
      // TODO: Strict path equality is false on trailing-slash routes, as in the built app. Compare paths
      // with the trailing slash trimmed.
      onBaseRoute: Boolean(module) && route.path === moduleBaseRoute(module!),
    }
  })
}

/**
 * Select a sub-function.
 *
 * `replace`, not `push`: tab switching inside one experience is not a
 * navigation a user expects the back button to unwind one step at a time.
 *
 * @experimental
 */
export function useSubFunctionNavigation() {
  const route = useRoute()
  const router = useRouter()
  return {
    select(module: ModuleManifest, fn: SubFunctionDecl) {
      return router.replace(subFunctionRoute(module, fn, carriedModuleQuery(route)))
    },
  }
}
