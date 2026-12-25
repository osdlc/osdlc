import { computed, shallowReactive, type ComputedRef } from 'vue'

import type { ContextValue } from '../utils/when'

/**
 * The reactive key-value store `when` clauses read.
 *
 * The frame sets `inputFocus`, `activeModule`, `panelFocus.<id>` and `isDesktop` (see
 * `plugins/context-keys.client.ts`). A module sets its own, such as
 * `terminalFocus`, through `ctx.registerContextKey`, so the key is withdrawn
 * with the module. An unset key reads as `undefined`, which a `when` clause
 * treats as false.
 *
 * `panelFocus.<id>` follows a `data-panel-id="<id>"` attribute on the focused
 * element or an ancestor of it (the convention for panel components). The lookup
 * is `closest()`, which does not cross shadow roots: focus inside a web
 * component only finds a panel marker in the same tree.
 */
const keys = shallowReactive(new Map<string, ContextValue>())

/**
 * The store of context keys, the values that `when` clauses read.
 * {@link useContextKeys} returns it.
 *
 * @experimental
 */
export interface ContextKeys {
  /** Set a key. `undefined` removes it. */
  set(key: string, value: ContextValue | undefined): void
  get(key: string): ContextValue | undefined
  /** A reactive view of one key. */
  read(key: string): ComputedRef<ContextValue | undefined>
}

const store: ContextKeys = {
  set(key, value) {
    if (value === undefined) keys.delete(key)
    else if (keys.get(key) !== value) keys.set(key, value)
  },
  get: (key) => keys.get(key),
  read: (key) => computed(() => keys.get(key)),
}

/**
 * This window's context keys, one store that every caller shares. The `when`
 * clauses of commands, tab sources and shortcut rows read it, so a key set here
 * can turn any of them on or off.
 *
 * A module sets its keys through `ctx.registerContextKey` instead, so that each
 * key is withdrawn with the module. The frame's own keys include
 * `activeModule`, `inputFocus`, `isDesktop` and `panelFocus.<id>`.
 *
 * @experimental
 */
export function useContextKeys(): ContextKeys {
  return store
}

/**
 * Drop every key. Test-only.
 *
 * @experimental
 */
export function resetContextKeys(): void {
  keys.clear()
}
