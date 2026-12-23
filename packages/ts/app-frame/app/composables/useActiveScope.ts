/**
 * The active scope, as the frame sees it — host-registered providers, not a
 * store the frame owns.
 *
 * `useScopeSelection` is a *store* an app may or may not use; `useVaultScope`
 * is the host's own truth and lives outside the frame entirely. Neither is
 * something frame chrome can reach for.
 *
 * So: host-registered providers, read inside a computed (the same shape and the
 * same reasons as `useContextPath`'s segment providers). The frame learns
 * `ScopeItem`s and nothing else, and a host that registers nothing gets an
 * empty scope — which reads as "no multi-item scope exists here".
 *
 * Two providers: the roster ({@link ActiveScopeProvider}) and the fallback item
 * ({@link ScopeFallbackItemProvider}).
 */
import { computed, reactive, type ComputedRef } from 'vue'
import type { ScopeItem } from './useScopeSelection'

/**
 * Returns the items currently in scope, in the host's own order.
 *
 * @experimental
 */
export type ActiveScopeProvider = () => readonly ScopeItem[]

/**
 * The one item the host's OWN pointer holds, when the host can name it.
 *
 * Separate from the roster because it answers a different question. The roster
 * is what the user put in scope; this is what a read taking no item handle
 * actually reaches, which need not be in that roster at all. Chrome that has to
 * say which item a view is really showing needs both, and cannot derive either
 * from the other.
 *
 * @experimental
 */
export type ScopeFallbackItemProvider = () => ScopeItem | null

const state = reactive<{
  provider: ActiveScopeProvider | null
  fallbackItem: ScopeFallbackItemProvider | null
}>({ provider: null, fallbackItem: null })

/**
 * Register (or clear, with `null`) the host's active-scope provider. Returns
 * the unregister function, matching `registerPathSegments`.
 *
 * @experimental
 */
export function registerActiveScope(provider: ActiveScopeProvider | null): () => void {
  state.provider = provider
  return () => {
    if (state.provider === provider) state.provider = null
  }
}

/**
 * The items currently in scope. Empty when no host registered a provider.
 *
 * @experimental
 */
export function useActiveScope(): ComputedRef<readonly ScopeItem[]> {
  return computed(() => state.provider?.() ?? [])
}

/**
 * Register (or clear, with `null`) the host's fallback-item provider. Returns
 * the unregister function, matching {@link registerActiveScope}.
 *
 * @experimental
 */
export function registerScopeFallbackItem(provider: ScopeFallbackItemProvider | null): () => void {
  state.fallbackItem = provider
  return () => {
    if (state.fallbackItem === provider) state.fallbackItem = null
  }
}

/**
 * The item the host's pointer holds, or `null`.
 *
 * Absence is safe, which is the point of the seam being separate: a host that
 * registers nothing gets chrome that names no item. Adopting the provider
 * upgrades that chrome from "one item, and not one of the N in scope" to naming
 * the item — it is never a prerequisite.
 *
 * @experimental
 */
export function useScopeFallbackItem(): ComputedRef<ScopeItem | null> {
  return computed(() => state.fallbackItem?.() ?? null)
}
