/**
 * Scope selection — the framework's generic multi-select + focus model.
 *
 * The frame speaks *scope item*, never a domain noun. A scope item is the
 * smallest thing an application lets the user put in or out of scope: a
 * workspace, a project root, a connected device, a data source. All the frame
 * knows is `{ id, label, hue, available }` — an identity, something to render,
 * a colour seed, and whether it can be acted on at all.
 *
 * Two pieces of state, deliberately distinct:
 *
 *   - **scope** — a MULTI-select set. What the `●/○` toggles write.
 *   - **focused** — at most ONE item, and orthogonal to scope. Focus is not
 *     "a scope of one": it is a mode the whole shell enters, which is why an
 *     app needs to restore the prior scope exactly when it exits. Keeping the
 *     scope set intact underneath a focus is what makes that restore free.
 *
 * `effectiveScope` collapses the two into the list a read should actually run
 * against: the focused item alone while focused, otherwise the scope set, and
 * in both cases filtered to items that are currently available.
 *
 * Nothing here persists or fetches. The store is provided with sane defaults
 * (extension contract §2b.4) and an app is free to ignore it entirely and bind
 * its own refs to `<ScopeItemPane>` / `<ScopeItemRail>` through `v-model`.
 */
import { computed, ref, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'

/**
 * The generic projection every scope-bearing domain must supply.
 *
 * `hue` is a bare OKLCH hue angle (0–360) consumed through `--ds-vault-hue`; the
 * chroma and lightness stops belong to the theme, so an item contributes
 * exactly one number and inherits the ramp. Omit it and the item inherits
 * whatever hue is in scope on its ancestor.
 *
 * @experimental
 */
export interface ScopeItem {
  id: string
  label: string
  hue?: number | string
  /** Absent means available. Unavailable items render flat and refuse scope. */
  available?: boolean
}

/**
 * Availability with the default applied. Absent `available` means available.
 *
 * @experimental
 */
export function isScopeItemAvailable(item: ScopeItem): boolean {
  return item.available !== false
}

/**
 * The toggle rule, as a pure function so it can be tested and reused.
 *
 * `allowEmpty: false` (the default, and the mock's behaviour) refuses the last
 * removal rather than dropping to an empty scope — a shell whose scope can go
 * empty has to grow an "everything is filtered out" state everywhere downstream.
 *
 * @experimental
 */
export function nextScope(
  current: readonly string[],
  id: string,
  options: { allowEmpty?: boolean } = {},
): string[] {
  if (!current.includes(id)) return [...current, id]
  if (current.length === 1 && !options.allowEmpty) return [...current]
  return current.filter((entry) => entry !== id)
}

/**
 * Options of {@link useScopeSelection}: the state it starts from, the roster,
 * and whether the scope may become empty.
 *
 * @experimental
 */
export interface ScopeSelectionOptions {
  /** The item roster. Only read to compute `effectiveScope`'s availability filter. */
  items?: MaybeRefOrGetter<readonly ScopeItem[]>
  scope?: readonly string[]
  focused?: string | null
  allowEmpty?: boolean
}

/**
 * What {@link useScopeSelection} returns: the scope, the focused item, and the
 * calls that change them.
 *
 * @experimental
 */
export interface ScopeSelection {
  scope: Ref<string[]>
  focused: Ref<string | null>
  /** Scope membership. Deliberately NOT affected by focus — see `effectiveScope`. */
  isInScope: (id: string) => boolean
  toggle: (id: string) => void
  setScope: (ids: readonly string[]) => void
  focus: (id: string | null) => void
  clearFocus: () => void
  /** What a read should run against: focus wins, then scope, minus the unavailable. */
  effectiveScope: ComputedRef<string[]>
}

/**
 * Create a scope selection: a set of selected items and, apart from it, at most
 * one focused item. Each call makes its own state, which is not saved.
 *
 * Run reads against `effectiveScope`. It is the focused item, else the scope,
 * without the items that the `items` roster marks unavailable or does not list.
 * With no roster, or an empty one, nothing is left out.
 *
 * @experimental
 */
export function useScopeSelection(options: ScopeSelectionOptions = {}): ScopeSelection {
  const scope = ref<string[]>([...(options.scope ?? [])])
  const focused = ref<string | null>(options.focused ?? null)

  const available = computed(() => {
    const items = toValue(options.items) ?? []
    return new Set(items.filter(isScopeItemAvailable).map((item) => item.id))
  })

  /** No roster supplied → nothing to filter against, so nothing is filtered out. */
  const passesAvailability = (id: string) =>
    (toValue(options.items) ?? []).length === 0 || available.value.has(id)

  return {
    scope,
    focused,
    isInScope: (id) => scope.value.includes(id),
    toggle(id) {
      scope.value = nextScope(scope.value, id, { allowEmpty: options.allowEmpty })
    },
    setScope(ids) {
      scope.value = [...ids]
    },
    focus(id) {
      focused.value = id
    },
    clearFocus() {
      focused.value = null
    },
    effectiveScope: computed(() => {
      const base = focused.value ? [focused.value] : scope.value
      return base.filter(passesAvailability)
    }),
  }
}
