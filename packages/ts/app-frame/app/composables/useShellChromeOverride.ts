/**
 * A page-scoped override of the shell chrome: while mounted, a page may hide
 * any region {@link ShellChromeOverride} names. A page that hides all of them
 * owns the window. `useShellChrome` gates are per host and static; this is per
 * page and reactive.
 *
 * Claims stack: each caller holds its own entry, the layout reads their OR,
 * and an entry is dropped when its caller's effect scope is disposed. The
 * active module's `layout: 'own'` joins the OR as one more claim, keyed on the
 * route, so it holds before the module's page mounts and ends when the route
 * leaves the module.
 */
import {
  computed,
  onScopeDispose,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { activeModuleId, findModule, moduleLayout, type ModuleLayout } from './useContributions'

/**
 * The regions a page hides while it is mounted. Claim it with
 * {@link claimShellChromeOverride}. A region it does not name stays as the host
 * configured it, unless another claim hides it.
 *
 * @experimental
 */
export interface ShellChromeOverride {
  /** The scope column. */
  hideScope?: boolean
  /** The browse column (the `secondary` pane). */
  hideBrowse?: boolean
  /** The experience strip, and the sub-function tab row with it. */
  hideStrip?: boolean
  /** The host's `#titlebar-leading` content (the traffic lights stay). */
  hideTitlebarLeading?: boolean
  /**
   * The whole titlebar. Under an overlay titlebar the OS still draws its
   * traffic lights over the page, so the page reserves their space and its
   * own drag region (`useWindowOverlayTitlebar`).
   */
  hideTitlebar?: boolean
  /** The aux (details/inspector) column. */
  hideAux?: boolean
  /** The status bar. */
  hideStatusbar?: boolean
  /** The document tab row (`ShellDocumentTabs`), for a page with no notion of open documents. The tabs stay open. */
  hideDocumentTabs?: boolean
  /** The panel regions (left, right and bottom). The panels stay mounted; each region keeps its size and tab. */
  hidePanels?: boolean
}

/**
 * The claims held now, by claim id. {@link mergeShellChromeOverrides} turns
 * them into one answer.
 *
 * @experimental
 */
export type ShellChromeOverrideClaims = Record<string, ShellChromeOverride>

/**
 * Nothing claimed: every region as the host configured it.
 *
 * @experimental
 */
export const NO_SHELL_CHROME_OVERRIDE: Readonly<Required<ShellChromeOverride>> = Object.freeze({
  hideScope: false,
  hideBrowse: false,
  hideStrip: false,
  hideTitlebarLeading: false,
  hideTitlebar: false,
  hideAux: false,
  hideStatusbar: false,
  hideDocumentTabs: false,
  hidePanels: false,
})

const SHELL_CHROME_OVERRIDE_KEYS = Object.keys(
  NO_SHELL_CHROME_OVERRIDE,
) as (keyof ShellChromeOverride)[]

/**
 * OR of every active claim; all false when there are none.
 *
 * @experimental
 */
export function mergeShellChromeOverrides(
  claims: Iterable<ShellChromeOverride>,
): Required<ShellChromeOverride> {
  const merged: Required<ShellChromeOverride> = { ...NO_SHELL_CHROME_OVERRIDE }
  for (const c of claims) {
    for (const key of SHELL_CHROME_OVERRIDE_KEYS) merged[key] ||= Boolean(c[key])
  }
  return merged
}

/**
 * What the frame hands to a module that declares `layout: 'own'`.
 *
 * @experimental
 */
export const OWN_LAYOUT_OVERRIDE: Readonly<ShellChromeOverride> = Object.freeze({
  hideScope: true,
  hideBrowse: true,
  hideStrip: true,
})

/**
 * The claim a module's layout makes: none for `shell`.
 *
 * @experimental
 */
export function layoutChromeOverride(layout: ModuleLayout): ShellChromeOverride {
  return layout === 'own' ? OWN_LAYOUT_OVERRIDE : {}
}

/**
 * The claim the module that owns `path` makes through its layout.
 *
 * @experimental
 */
export function routeLayoutOverride(path: string): ShellChromeOverride {
  return layoutChromeOverride(moduleLayout(findModule(activeModuleId(path))))
}

let nextClaimId = 0

/**
 * Hold a claim in `claims` that tracks `source` until the current effect
 * scope is disposed. The Nuxt-free core of {@link claimShellChromeOverride}.
 *
 * @experimental
 */
export function claimShellChromeOverrideIn(
  claims: Ref<ShellChromeOverrideClaims>,
  source: MaybeRefOrGetter<ShellChromeOverride>,
): void {
  const id = `claim-${++nextClaimId}`
  watch(
    () => ({ ...toValue(source) }),
    (next) => {
      claims.value[id] = next
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    delete claims.value[id]
  })
}

function useClaims(): Ref<ShellChromeOverrideClaims> {
  return useState<ShellChromeOverrideClaims>('shell.chrome.override', () => ({}))
}

/**
 * Read side, for the layout: the merged active override, the active module's
 * layout included (all false when nobody claims).
 *
 * @experimental
 */
export function useShellChromeOverride(): ComputedRef<Required<ShellChromeOverride>> {
  const claims = useClaims()
  const route = useRoute()
  return computed(() =>
    mergeShellChromeOverrides([...Object.values(claims.value), routeLayoutOverride(route.path)]),
  )
}

/**
 * Write side, for a page: claim while `source` says so; released on scope dispose.
 *
 * @experimental
 */
export function claimShellChromeOverride(source: MaybeRefOrGetter<ShellChromeOverride>): void {
  claimShellChromeOverrideIn(useClaims(), source)
}
