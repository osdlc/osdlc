/**
 * The verdict, experience-side: what a VIEW branches on.
 *
 * `useScopeCapability.ts` resolves what a view was handed — an arity, after the
 * probe narrowed the claim — and  puts that verdict in front of the view
 * that made the claim, so an experience never counts the scope by hand
 * (`items.length > 1`, `scope[0]`) and a later endpoint widening changes the
 * arity with no experience branching to edit.
 *
 * {@link ViewScope} answers exactly two questions, and every call site maps
 * onto one of them: *am I showing several at once* is
 * {@link ViewScope.spansMany}; *which one am I pointed at* is
 * {@link ViewScope.narrowed}. It deliberately carries nothing from the audit
 * vocabulary — `claimed`, `permitted`, `blocking`, `kind`, `honest`,
 * `contradictions` stay on `ScopeCapability` behind `useScopeCapabilityAudit`,
 * because handing them to an experience recreates the drift this removes.
 *
 * {@link resolveViewScope} is pure and is the single projection:
 * `ShellScopeNotice` passes its own resolved capability through it, so chrome
 * and stage cannot describe different things.
 */
import { computed, type ComputedRef } from 'vue'
import { findModule, type ScopeArity } from './useContributions'
import { resolveScopeCapability, type ScopeCapability } from './useScopeCapability'
import type { ScopeItem } from './useScopeSelection'
import { useActiveSubFunction } from './useSubFunction'
import { resolveViewScopeItem, useViewScopeItem } from './useViewScopeItem'

/**
 * What a view branches on. Nothing here is a claim — every field is resolved.
 *
 * @experimental
 */
export interface ViewScope {
  /** The effective arity, after the probe narrowed the claim. */
  arity: ScopeArity
  /** The items this view was projected over, in host order. */
  items: readonly ScopeItem[]
  /**
   * Which single item this view is pointed at: `?scopeItem=` matched by id,
   * else `items[0]`. Resolved whatever the arity — a view handed the whole
   * scope still has a designated item for its unaddressed side panels and
   * writes. A caller that must refuse to name one while spanning asks both
   * questions (`spansMany ? null : narrowed`).
   */
  narrowed: ScopeItem | null
  /** This view is showing several items at once. */
  spansMany: boolean
  /**
   * At least one declared read takes no item handle, so this view reads the
   * host's own default rather than the item the URL narrows to.
   */
  readsHostDefault: boolean
}

/**
 * What {@link useViewScope} resolves for. With none of them, it answers for the
 * view the route is on.
 *
 * @experimental
 */
export interface UseViewScopeOptions {
  /** The module to resolve for. Absent = the route's module. */
  moduleId?: () => string | undefined
  /** The sub-function to resolve for. Absent = the route's `?fn=`. */
  subFunctionId?: () => string | undefined
  /**
   * The items the view renders. Absent = `useActiveScope()`. A fixture list
   * narrows correctly, because the projection consults nothing but the list
   * it was handed; a tile instance passes its own single item, which makes
   * `spansMany` false and `narrowed` that item inside the tile.
   */
  items?: () => readonly ScopeItem[]
}

/**
 * The single projection, pure.
 *
 * `readsHostDefault` is `capability.blocking.length > 0` — the same one test
 * `scopeNoticeSource` selects the banner's host paragraph on, so the banner
 * and a view branching on this cannot disagree. Not an every-read-incapable
 * test; `scopeNoticeSource` says why.
 *
 * @experimental
 */
export function resolveViewScope(
  capability: ScopeCapability,
  items: readonly ScopeItem[],
  requestedItemId?: string,
): ViewScope {
  return {
    arity: capability.arity,
    items,
    narrowed: resolveViewScopeItem(requestedItemId, items) ?? null,
    spansMany: capability.arity !== 'exactly-one' && items.length > 1,
    readsHostDefault: capability.blocking.length > 0,
  }
}

/**
 * The projection for the view the route is on, reactive.
 *
 * The narrowing comes from `useViewScopeItem`: that composable reads the
 * URL and this one reads that composable, so `?scopeItem=` keeps exactly one
 * reader, with the pure `resolveViewScopeItem` the shared rule underneath both.
 * Safe off an experience route: no module resolves to an empty capability,
 * which projects as `exactly-one` over whatever items were handed in.
 *
 * @experimental
 */
export function useViewScope(options?: UseViewScopeOptions): ComputedRef<ViewScope> {
  const stage = useActiveSubFunction()
  const narrowing = useViewScopeItem(options?.items)
  return computed(() => {
    const module = options?.moduleId ? findModule(options.moduleId()) : stage.value.module
    const subFunctionId = options?.subFunctionId ? options.subFunctionId() : stage.value.active?.id
    const capability = resolveScopeCapability(module, subFunctionId)
    return resolveViewScope(capability, narrowing.value.items, narrowing.value.requested)
  })
}
