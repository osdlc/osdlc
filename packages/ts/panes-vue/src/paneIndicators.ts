/**
 * Collapsed-pane indicators — the chrome a pane leaves behind when it folds.
 *
 * A collapsed pane does not disappear: it shrinks to a narrow, still-clickable
 * strip. That strip's style comes from a **registry**, so an application can
 * register its own and have it appear everywhere a style can be chosen,
 * including the right-click override menu, without patching this package.
 *
 * Three styles ship built in, plus `rail`, kept so an existing consumer can
 * pin it:
 *
 * | id      | width | shows                                                |
 * | ------- | ----- | ---------------------------------------------------- |
 * | `spine` | 13px  | icon + drag grip (the default)                       |
 * | `tab`   | 21px  | rotated label                                        |
 * | `peek`  | 8px   | a hot edge; hover overlays the pane, click docks it   |
 * | `rail`  | 44px  | icon + rotated label (honours `PaneConfig.railWidth`) |
 *
 * Nothing here knows what a pane *means*; a style is pure presentation data.
 */
import { reactive, toRaw } from 'vue'

/** Opaque, caller-chosen indicator style id (e.g. 'spine', 'tab', 'peek'). */
export type PaneIndicatorId = string

/**
 * One registered indicator style. Everything is presentation data — no
 * component, no behaviour flags beyond the ones the pane chrome itself honours,
 * so a style is serialisable and an app can declare one inline.
 * @experimental
 */
export interface PaneIndicatorDefinition {
  /** Opaque id, unique within a registry. Also the persisted value. */
  id: PaneIndicatorId
  /** Short human label, shown in the override menu. */
  label: string
  /** Optional one-line explanation, shown beside the label in the menu. */
  description?: string
  /**
   * Collapsed size in px, along the axis (width in a row, height in a column).
   * Omit to honour the pane's own `railWidth`, as the `rail` built-in does.
   */
  width?: number
  /** Render the pane's icon/expand glyph. */
  icon?: boolean
  /** Render the pane's title as a label: rotated in a row, horizontal in a column. */
  showLabel?: boolean
  /** Render the drag-grip texture (a hover affordance). */
  grip?: boolean
  /**
   * Hovering the indicator overlays the pane *absolutely* over its neighbour
   * rather than re-flowing the group, so the layout does not move. Clicking
   * docks the pane (a normal expand).
   */
  peek?: boolean
  /**
   * Size of the peek overlay in px, along the axis (height in a column).
   * Defaults to the pane's expanded size.
   */
  peekWidth?: number
  /** Extra class on the indicator root, so an app can style its own style. */
  className?: string
  /** Keep this style out of the override menu, and out of {@link PaneIndicatorMenuRequest.styles}. */
  hidden?: boolean
}

/**
 * The `spine` built-in: a 13px icon strip. The package default.
 * @experimental
 */
export const SPINE_INDICATOR: PaneIndicatorDefinition = {
  id: 'spine',
  label: 'Spine',
  description: '13px icon strip',
  width: 13,
  icon: true,
  grip: true,
}

/**
 * The `tab` built-in: a 21px labelled flag.
 * @experimental
 */
export const TAB_INDICATOR: PaneIndicatorDefinition = {
  id: 'tab',
  label: 'Tab',
  description: 'labelled flag',
  width: 21,
  showLabel: true,
}

/**
 * The `peek` built-in: an 8px hot edge that overlays on hover, docks on click.
 * @experimental
 */
export const PEEK_INDICATOR: PaneIndicatorDefinition = {
  id: 'peek',
  label: 'Peek',
  description: 'hover overlays, click docks',
  width: 8,
  peek: true,
}

/**
 * The `rail` built-in: an icon plus a rotated label at `PaneConfig.railWidth`
 * (44px by default). Declares no `width`, so the pane's own `railWidth` still
 * wins.
 * @experimental
 */
export const RAIL_INDICATOR: PaneIndicatorDefinition = {
  id: 'rail',
  label: 'Rail',
  description: 'wide labelled rail',
  icon: true,
  showLabel: true,
}

/**
 * The styles every registry starts with, in menu order.
 * @experimental
 */
export const BUILT_IN_PANE_INDICATORS: PaneIndicatorDefinition[] = [
  SPINE_INDICATOR,
  TAB_INDICATOR,
  PEEK_INDICATOR,
  RAIL_INDICATOR,
]

/**
 * The style used when no layer resolves to a registered one.
 * @experimental
 */
export const DEFAULT_PANE_INDICATOR: PaneIndicatorId = 'spine'

/**
 * The registration API for indicator styles. Reactive: registering a style
 * after mount updates every resolved indicator and the override menu.
 * @experimental
 */
export interface PaneIndicatorRegistry {
  /**
   * Register a style, or replace the one that has its id. Returns a disposer
   * that takes back this registration only: a style it replaced applies again,
   * and a later registration of the same id stays. An app that registers from a
   * component scope can call it on unmount.
   */
  register(definition: PaneIndicatorDefinition): () => void
  /** Look a style up by id. */
  get(id: PaneIndicatorId): PaneIndicatorDefinition | undefined
  /** Whether a style id is registered. */
  has(id: PaneIndicatorId): boolean
  /** Every registered style, in registration order. */
  list(): PaneIndicatorDefinition[]
}

/**
 * Create a registry seeded with `definitions` (the four built-ins by default).
 * Pass `[]` for a registry that contains only what the app registers.
 * @experimental
 */
export function createPaneIndicatorRegistry(
  definitions: PaneIndicatorDefinition[] = BUILT_IN_PANE_INDICATORS,
): PaneIndicatorRegistry {
  // Every live registration of each id, oldest first. The last one applies. A
  // Map keeps the ids in the order they were first registered, and has no
  // inherited keys that an id such as 'constructor' could match.
  const byId = reactive(new Map<PaneIndicatorId, { definition: PaneIndicatorDefinition }[]>())

  function register(definition: PaneIndicatorDefinition): () => void {
    const { id } = definition
    // A wrapper of its own, so registering one definition twice makes two registrations.
    const registration = { definition }
    // Reads go through the raw map: an effect that registers a style must not
    // depend on the entry it writes.
    const live = () => toRaw(byId).get(id) ?? []
    byId.set(id, [...live(), registration])
    return () => {
      const rest = live().filter((r) => r !== registration)
      if (rest.length > 0) byId.set(id, rest)
      else byId.delete(id)
    }
  }

  for (const definition of definitions) register(definition)

  const get = (id: PaneIndicatorId) => byId.get(id)?.at(-1)?.definition

  return {
    register,
    get,
    has: (id) => byId.has(id),
    list: () => [...byId.keys()].map(get).filter((d): d is PaneIndicatorDefinition => !!d),
  }
}

/**
 * The user-owned half of indicator state — the `{ default, overrides }` shape.
 * Plain data so a host can persist it (localStorage, a Tauri store, an sdf
 * config) and hand the same object back; the controller never owns storage.
 */
export interface PaneIndicatorPreference {
  /** The user's global choice. `null` = follow whatever the app configured. */
  default: PaneIndicatorId | null
  /** Per-pane user overrides, keyed by pane id. The most specific layer. */
  overrides: Record<string, PaneIndicatorId>
}

/**
 * Everything a host needs to render its own indicator override menu, emitted as
 * `indicator-menu` by <PaneGroup>. A host with its own menu system sets
 * `indicator-menu="none"` and builds the menu from this.
 * @experimental
 */
export interface PaneIndicatorMenuRequest {
  paneId: string
  /** Presentational pane label. */
  label: string
  /** The originating contextmenu event (already `preventDefault`ed). */
  event: MouseEvent
  /** Selectable styles, hidden ones filtered out. */
  styles: PaneIndicatorDefinition[]
  /** The style currently in effect for this pane. */
  current: PaneIndicatorId
  /**
   * True when the current value comes from a per-pane override. An override that
   * names a style no longer registered does not count, because the pane follows
   * the next layer.
   */
  overridden: boolean
  /** The style this pane would show with the override removed. */
  inherited: PaneIndicatorId
}

/** A fresh, empty preference (user has chosen nothing). */
export function createPaneIndicatorPreference(): PaneIndicatorPreference {
  return reactive<PaneIndicatorPreference>({ default: null, overrides: {} })
}

/** The layers `resolvePaneIndicatorStyle` walks, most specific first. */
export interface PaneIndicatorLayers {
  /** Per-pane user override — `preference.overrides[paneId]`. */
  override?: PaneIndicatorId | null
  /** User setting — `preference.default`. */
  userDefault?: PaneIndicatorId | null
  /** App configuration for this one pane — `PaneConfig.indicator`. */
  paneConfig?: PaneIndicatorId | null
  /** App configuration for the whole group — `PaneGroupOptions.indicatorDefault`. */
  appDefault?: PaneIndicatorId | null
  /** Package default. Used only if it is itself registered. */
  packageDefault?: PaneIndicatorId
}

/**
 * Resolve one pane's effective indicator style, walking
 * {@link PaneIndicatorLayers} most specific first. A per-pane override
 * therefore survives a change to the global default.
 *
 * `isRegistered` lets an unknown id fall through instead of breaking: a
 * persisted override naming a style the app no longer registers degrades to the
 * next layer rather than rendering nothing.
 */
export function resolvePaneIndicatorStyle(
  layers: PaneIndicatorLayers,
  isRegistered: (id: PaneIndicatorId) => boolean = () => true,
): PaneIndicatorId {
  const chain = [
    layers.override,
    layers.userDefault,
    layers.paneConfig,
    layers.appDefault,
    layers.packageDefault ?? DEFAULT_PANE_INDICATOR,
  ]
  for (const candidate of chain) {
    if (candidate && isRegistered(candidate)) return candidate
  }
  return layers.packageDefault ?? DEFAULT_PANE_INDICATOR
}
