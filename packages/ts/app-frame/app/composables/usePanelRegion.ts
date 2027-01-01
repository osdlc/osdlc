import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
  type ShallowRef,
} from 'vue'
// Type-only: the panes package is consumed here as a shape, never imported at
// runtime, so a test of this module never loads `@osdlc/panes-vue`'s components.
import type { PaneConfig, PaneGroupController } from '@osdlc/panes-vue'
import { useContextKeys } from './useContextKeys'
import { registerTabSource } from './useTabSources'
import { usePanels, usePlatform, type PanelContribution } from './useContributions'
import { effectiveLocation, type PanelLocation } from './usePanelLocations'
import { useViewHost } from './useDetachedViews'
import {
  createLocalStoragePaneStore,
  hydratePaneConfigs,
  snapshotFromState,
  type PanePersistenceStore,
} from './usePanePersistence'

/**
 * The panel regions. There are three, one per `PanelLocation`, and each
 * is its own instance of this composable with its own selection, persisted size,
 * context keys and commands:
 *
 *   bottom  a column `PaneGroup` nested inside the layout's `main` pane, whose
 *           `panel` pane holds the tabs (`content` above, `panel` below)
 *   left    the `panel-left` pane of the layout's ROW group, between `secondary`
 *           and `main`
 *   right   the `panel-right` pane of the same row group, between `main` and `aux`
 *
 * The side regions are panes of their own: they share no space with `secondary`
 * or `aux` and never stack into them. A region with no panel is hidden.
 *
 * Everything a region does is a call on its group's controller, so there is one
 * state and the divider drag, the chord and the command cannot disagree:
 *
 *   toggle    collapse / expand the region's pane (it leaves its indicator bar);
 *             the tab row's collapse button does the same through the controller
 *   hide      a page's `hidePanels` claim, or no panel at this location —
 *             `hide(pane)`, which keeps size and collapse for `show`
 *   maximize  hide every other showing pane of the group (`content` for the
 *             bottom region; `scope`, `secondary`, `main`, `aux` and the other
 *             side pane for a side region), grow the region
 *             to the container; restore undoes both, except for a pane another
 *             owner hid in the meantime. Only one side region can be
 *             maximized: maximizing one restores the other first. The main pane is
 *             `keepMounted`, so it is only taken out of layout (`display: none`)
 *             and the stage keeps its state
 *
 * Size and collapse persist under one key per location for the whole region, not
 * per experience: the region is the frame's, not an experience's. A maximized
 * size is never written, so a reload while maximized comes back at the size the
 * user chose.
 */

/**
 * The id of the pane above the bottom region, which holds the main content.
 *
 * @experimental
 */
export const PANEL_MAIN = 'content'
/**
 * The id of the bottom region's own pane, which holds the panel tabs.
 *
 * @experimental
 */
export const PANEL_PANE = 'panel'

/**
 * The layout's centre pane, which a side region maximizes over.
 *
 * @experimental
 */
export const STAGE_MAIN = 'main'

/**
 * Storage key of the bottom region's `{ panel: { width, collapsed } }` snapshot.
 *
 * @experimental
 */
export const PANEL_REGION_STORE_KEY = 'panel-region'

/**
 * The bottom region's panes: the host's main content above, the tabbed panel below.
 *
 * @experimental
 */
export const PANEL_REGION_PANES: readonly PaneConfig[] = Object.freeze([
  // `keepMounted`: maximize hides this pane, and the stage inside it must keep
  // its state (a routed page's scroll, an editor's buffer) across the restore.
  { id: PANEL_MAIN, mode: 'flex', minWidth: 120, focusRing: false, keepMounted: true },
  {
    id: PANEL_PANE,
    mode: 'resizable',
    // Along the column axis these are heights.
    width: 240,
    minWidth: 96,
    collapsible: true,
    // The tab row is the pane's only header and carries the collapse and
    // maximize controls (ShellPanelRegion); `title` still labels the indicator.
    header: false,
    side: 'end',
    title: 'Panels',
    indicator: 'spine',
    focusRing: false,
  },
])

/**
 * The side regions' panes, declared statically in the layout's row group.
 *
 * @experimental
 */
export const PANEL_SIDE_PANES: Readonly<Record<'left' | 'right', PaneConfig>> = Object.freeze({
  left: {
    id: 'panel-left',
    mode: 'resizable',
    width: 320,
    minWidth: 220,
    collapsible: true,
    header: false,
    title: 'Panels',
    indicator: 'tab',
    focusRing: false,
  },
  right: {
    id: 'panel-right',
    mode: 'resizable',
    width: 320,
    minWidth: 220,
    collapsible: true,
    header: false,
    side: 'end',
    title: 'Panels',
    indicator: 'tab',
    focusRing: false,
  },
})

interface RegionGeometry {
  /** The pane the tabs live in. */
  pane: string
  /**
   * The group's main pane (`content` for bottom, the layout's `main` for a side
   * region). Not read by maximize, which hides every sibling of `pane`.
   */
  main: string
  storeKey: string
  baseConfig: PaneConfig
  keys: { available: string; visible: string; maximized: string }
  /** The tab strip's aria-label. */
  label: string
}

/**
 * Context key: the bottom region holds a panel and no page has hidden it.
 *
 * @experimental
 */
export const PANEL_KEY_AVAILABLE = 'panelsAvailable'
/**
 * Context key: the bottom region is available and not collapsed.
 *
 * @experimental
 */
export const PANEL_KEY_VISIBLE = 'panelsVisible'
/**
 * Context key: the bottom region is maximized over the main content.
 *
 * @experimental
 */
export const PANEL_KEY_MAXIMIZED = 'panelsMaximized'

const GEOMETRY: Record<PanelLocation, RegionGeometry> = {
  bottom: {
    pane: PANEL_PANE,
    main: PANEL_MAIN,
    storeKey: PANEL_REGION_STORE_KEY,
    baseConfig: PANEL_REGION_PANES[1]!,
    keys: {
      available: PANEL_KEY_AVAILABLE,
      visible: PANEL_KEY_VISIBLE,
      maximized: PANEL_KEY_MAXIMIZED,
    },
    label: 'Bottom panel',
  },
  left: {
    pane: PANEL_SIDE_PANES.left.id,
    main: STAGE_MAIN,
    storeKey: `${PANEL_REGION_STORE_KEY}-left`,
    baseConfig: PANEL_SIDE_PANES.left,
    keys: {
      available: 'panelsLeftAvailable',
      visible: 'panelsLeftVisible',
      maximized: 'panelsLeftMaximized',
    },
    label: 'Left panel',
  },
  right: {
    pane: PANEL_SIDE_PANES.right.id,
    main: STAGE_MAIN,
    storeKey: `${PANEL_REGION_STORE_KEY}-right`,
    baseConfig: PANEL_SIDE_PANES.right,
    keys: {
      available: 'panelsRightAvailable',
      visible: 'panelsRightVisible',
      maximized: 'panelsRightMaximized',
    },
    label: 'Right panel',
  },
}

/**
 * The DOM id of a panel's tab button in `ShellPanelRegion`.
 *
 * @experimental
 */
export function panelTabId(panelId: string): string {
  return `panel-tab-${panelId}`
}

/**
 * The geometry of a location: its pane id, storage key and context keys.
 *
 * @experimental
 */
export function panelRegionGeometry(location: PanelLocation): Readonly<RegionGeometry> {
  return GEOMETRY[location]
}

/**
 * Options of {@link usePanelRegion}: which region it is, what may hide it, and
 * where its size is saved.
 *
 * @experimental
 */
export interface PanelRegionOptions {
  /** Which region this is. Defaults to `bottom`. */
  location?: PanelLocation
  /** True while a page's `hidePanels` claim holds. */
  hidden?: MaybeRefOrGetter<boolean>
  /**
   * Sibling panes another owner holds hidden now (a page's `hideScope` or
   * `hideAux` claim). A restore from maximize leaves them hidden.
   */
  heldHidden?: MaybeRefOrGetter<readonly string[]>
  store?: PanePersistenceStore
  /** Debounce window for write-back, in ms. Defaults to 300. */
  debounceMs?: number
}

/**
 * One panel region: its tabs, which of them shows, and the calls that show,
 * collapse and maximize it.
 *
 * @experimental
 */
export interface PanelRegion {
  readonly location: PanelLocation
  /** The panels sitting at this location now, ordered. */
  panels: ComputedRef<PanelContribution[]>
  /** The showing tab: the selected one if it is still contributed, else the first. */
  activeId: ComputedRef<string | undefined>
  /** There is at least one panel and no page has hidden the region. */
  available: ComputedRef<boolean>
  /** Available and not collapsed. */
  visible: ComputedRef<boolean>
  maximized: Ref<boolean>
  select(id: string): void
  /** Show or hide the region. Inert when it is not available. */
  toggle(): void
  /** Grow the region to fill its group, or restore. Inert unless the region is visible. */
  toggleMaximize(): void
  /** Expand the region if it is collapsed, e.g. after a panel moved into it. */
  reveal(): void
  /** Seed for the region's pane config(s): the saved size and collapse. */
  hydrate(): PaneConfig[]
}

/** The region the layout has mounted at each location; the commands drive it. */
const activeRegions: Record<PanelLocation, ShallowRef<PanelRegion | null>> = {
  bottom: shallowRef(null),
  left: shallowRef(null),
  right: shallowRef(null),
}

/**
 * The mounted layout's region at a location (default `bottom`), or null.
 *
 * @experimental
 */
export function useActivePanelRegion(location: PanelLocation = 'bottom') {
  return activeRegions[location]
}

/** Selection survives a region's remount; `activeId` falls back when it is gone. */
const selectedIds: Record<PanelLocation, Ref<string | undefined>> = {
  bottom: ref(),
  left: ref(),
  right: ref(),
}

/**
 * Forget the remembered tabs; for tests, which share this module-level state.
 *
 * @experimental
 */
export function resetPanelSelection(): void {
  for (const id of Object.values(selectedIds)) id.value = undefined
}

/**
 * Drop the remembered tab at a location if it is this panel, e.g. once it moved away.
 *
 * @experimental
 */
export function forgetPanelSelection(location: PanelLocation, panelId: string): void {
  if (selectedIds[location].value === panelId) selectedIds[location].value = undefined
}

/**
 * Show a panel's tab at a location, e.g. right after a move into it.
 *
 * @experimental
 */
export function selectPanelAt(location: PanelLocation, panelId: string): void {
  selectedIds[location].value = panelId
}

/**
 * Run one panel region of the layout. `controller` is the controller of the
 * `<PaneGroup>` that holds the region's pane, or null until the group mounts.
 * The region hides itself while it has no panel, sets its context keys, saves
 * its size and collapse, and registers its tabs as a tab source.
 *
 * The layout calls it once for each location, in its setup. Anywhere else,
 * reach the mounted region with {@link useActivePanelRegion}.
 *
 * @experimental
 */
export function usePanelRegion(
  controller: MaybeRefOrGetter<PaneGroupController | null | undefined>,
  options: PanelRegionOptions = {},
): PanelRegion {
  const location = options.location ?? 'bottom'
  const geo = GEOMETRY[location]
  const selectedId = selectedIds[location]
  const store = options.store ?? createLocalStoragePaneStore()
  const debounceMs = options.debounceMs ?? 300
  const keys = useContextKeys()
  // A panel in its own window is out of the region; it returns on dock.
  const viewHost = useViewHost()
  const allPanels = usePanels(location, effectiveLocation)
  const panels = computed(() => allPanels.value.filter((panel) => !viewHost.isHidden(panel.id)))
  const current = computed(() => toValue(controller) ?? null)
  const ctl = () => current.value

  const activeId = computed(() =>
    panels.value.some((p) => p.id === selectedId.value) ? selectedId.value : panels.value[0]?.id,
  )
  const available = computed(() => panels.value.length > 0 && !toValue(options.hidden))
  const maximized = ref(false)
  /** The user's own choice, which is saved. */
  const collapsed = computed(() => ctl()?.state[geo.pane]?.collapsed ?? false)
  /** On screen or not: in a narrow window the region shows while its drawer is open. */
  const folded = computed(() => {
    const c = ctl()
    return !!c?.isFolded(geo.pane) && !(c.drawers.value && c.peeking.value === geo.pane)
  })
  const visible = computed(() => available.value && !folded.value)

  // The pane exists in the group always; it is absent from layout (not merely
  // empty) when nothing can be shown in it.
  watch(
    [current, available],
    ([c, on]) => {
      if (!c) return
      if (on) c.show(geo.pane)
      else {
        setMaximized(false)
        c.hide(geo.pane)
      }
    },
    { immediate: true },
  )

  // What maximize took out of layout and the size to give back (a height for
  // the bottom region, a width for a side one).
  let restoreSize = 0
  let hiddenByMaximize: string[] = []
  // A region the user collapsed can still be open, as a drawer.
  let restoreCollapsed = false
  // The region's snapshot just before maximizing; the write-back compares the
  // first snapshot after the restore against it (see the watcher below).
  let preMaximize: string | null = null
  function setMaximized(next: boolean): void {
    const c = ctl()
    if (next === maximized.value || !c) return
    // The side regions share the row group's `main` pane, so only one of them
    // can own the maximize: the other is restored first.
    if (next && location !== 'bottom') {
      const other = activeRegions[location === 'left' ? 'right' : 'left'].value
      if (other?.maximized.value) other.toggleMaximize()
    }
    if (next) preMaximize = JSON.stringify(ownSnapshot(c))
    maximized.value = next
    if (next) {
      restoreSize = c.state[geo.pane]!.preferredWidth
      // Every sibling that is showing goes too, or the row would overflow.
      hiddenByMaximize = c.order.filter((id) => id !== geo.pane && !c.state[id]!.hidden)
      for (const id of hiddenByMaximize) c.hide(id)
      restoreCollapsed = collapsed.value
      // Takes it out of its drawer. A region beside the page is expanded already.
      c.expand(geo.pane)
      c.resize(geo.pane, c.containerWidth.value)
    } else {
      // A pane another owner hid during the maximize stays hidden: that owner's
      // `hide` was a no-op on an already hidden pane, so nothing re-hides it.
      const held = new Set(toValue(options.heldHidden) ?? [])
      const other =
        location === 'bottom' ? null : activeRegions[location === 'left' ? 'right' : 'left'].value
      if (other && !other.available.value) held.add(GEOMETRY[other.location].pane)
      for (const id of hiddenByMaximize) if (!held.has(id)) c.show(id)
      hiddenByMaximize = []
      c.resize(geo.pane, restoreSize)
      if (restoreCollapsed) c.collapse(geo.pane)
      restoreCollapsed = false
    }
  }

  // The indicator's expand/collapse controls collapse the pane
  // without going through `toggle`; a collapsed region cannot stay maximized.
  watch(collapsed, (isCollapsed) => {
    if (isCollapsed) setMaximized(false)
  })

  // The container can resize while maximized; keep filling it.
  watch(
    () => ctl()?.containerWidth.value,
    (height) => {
      if (maximized.value && height) ctl()?.resize(geo.pane, height)
    },
  )

  // A `watch` callback, not a `watchEffect`: `keys.set` reads the key to skip
  // an unchanged write, and an effect that reads what it writes triggers itself.
  watch(
    [available, visible, maximized],
    ([isAvailable, isVisible, isMaximized]) => {
      keys.set(geo.keys.available, isAvailable)
      keys.set(geo.keys.visible, isVisible)
      keys.set(geo.keys.maximized, isMaximized)
    },
    { immediate: true },
  )

  // A side region lives in the layout's row group, so the snapshot is cut down
  // to this region's pane: the other panes are the layout's, persisted per experience.
  function ownSnapshot(c: PaneGroupController) {
    const all = snapshotFromState(c.order, c.configs, c.state)
    const own = all[geo.pane]
    return own ? { [geo.pane]: own } : {}
  }

  // Write-back of size and collapse, debounced, skipped while maximized.
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: ReturnType<typeof snapshotFromState> | null = null
  function flush(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (pending) store.set(geo.storeKey, pending)
    pending = null
  }
  watch(
    () => {
      const c = ctl()
      return c && !maximized.value ? ownSnapshot(c) : null
    },
    (snapshot, prev) => {
      if (!snapshot) {
        // A null that is no maximize (the group unmounted) ends any restore
        // window: the next snapshot is a hydrated baseline, not a restore.
        if (!maximized.value) preMaximize = null
        return
      }
      // `prev == null` is the first resolution (the hydrated baseline) or the
      // restore from maximize. The baseline is never a user edit. The restore
      // is not one either unless it differs from the pre-maximize snapshot: a
      // collapse that ends the maximize (`toggle`, the indicator) lands in this
      // same snapshot and must still be written. The match is exact, so a
      // restore that lands on a different width than it left (a clamp, say) is
      // written too: an extra write of the live state, never a lost one.
      //
      // The baseline is spent by any non-null snapshot. One that arrives with a
      // non-null `prev` means maximize and restore fell in one tick, so the
      // watcher never saw the null; left set, it would make a remounted group's
      // hydrated snapshot look like a user edit.
      const baseline = preMaximize
      preMaximize = null
      if (prev == null && (baseline === null || baseline === JSON.stringify(snapshot))) return
      pending = snapshot
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(flush, debounceMs)
    },
    { deep: true },
  )
  onScopeDispose(() => {
    flush()
    for (const key of Object.values(geo.keys)) {
      keys.set(key, undefined)
    }
  })

  const region: PanelRegion = {
    location,
    panels,
    activeId,
    available,
    visible,
    maximized,
    select(id) {
      selectedId.value = id
    },
    toggle() {
      const c = ctl()
      if (!c || !available.value) return
      if (maximized.value) {
        setMaximized(false)
        // In a narrow window the restore has already put the region away.
        if (folded.value) return
      }
      c.toggle(geo.pane)
    },
    toggleMaximize() {
      if (visible.value) setMaximized(!maximized.value)
    },
    reveal() {
      const c = ctl()
      if (!c || !available.value || !folded.value) return
      if (c.drawers.value) c.setPeeking(geo.pane)
      else c.expand(geo.pane)
    },
    hydrate() {
      const base = location === 'bottom' ? [...PANEL_REGION_PANES] : [geo.baseConfig]
      return hydratePaneConfigs(base, store.get(geo.storeKey))
    },
  }

  // "Move Back" asks for the panel, so it shows even if the region was collapsed,
  // or another tab chosen, while it was out.
  const stopMovedBack = viewHost.onMovedBack((id) => {
    if (!panels.value.some((panel) => panel.id === id)) return
    region.select(id)
    region.reveal()
  })
  onScopeDispose(stopMovedBack)

  activeRegions[location].value = region
  // The region's tabs take the peer-tab commands while focus is inside it.
  // Selecting hides the body focus was in, so focus moves to the new tab.
  const regionElement = () =>
    typeof document === 'undefined'
      ? null
      : document.querySelector(`[data-panel-region="${location}"]`)
  registerTabSource({
    id: `panels.${location}`,
    element: regionElement,
    count: () => panels.value.length,
    activeIndex: () => panels.value.findIndex((panel) => panel.id === activeId.value),
    activate(index) {
      const panel = panels.value[index]
      if (!panel) return
      region.select(panel.id)
      document.getElementById(panelTabId(panel.id))?.focus()
    },
  })
  onScopeDispose(() => {
    if (activeRegions[location].value === region) activeRegions[location].value = null
  })
  return region
}

interface PanelCommandSpec {
  id: string
  title: string
  keybinding?: string
  when: string
  location: PanelLocation
  run: (region: PanelRegion) => void
}

/** Command-id suffix and palette label per location; bottom keeps the original ids. */
const COMMAND_NAMES: Record<PanelLocation, { suffix: string; label: string }> = {
  bottom: { suffix: '', label: 'Panel' },
  left: { suffix: 'Left', label: 'Left Panel' },
  right: { suffix: 'Right', label: 'Right Panel' },
}

// `when` is what makes these inert without a region: nothing at that location,
// a page hid it, or (for maximize) the region is collapsed. Only the bottom
// region has chords; the side ones are palette commands.
const PANEL_COMMANDS: PanelCommandSpec[] = (['bottom', 'left', 'right'] as const).flatMap(
  (location): PanelCommandSpec[] => {
    const { suffix, label } = COMMAND_NAMES[location]
    const { keys: regionKeys } = GEOMETRY[location]
    const bottom = location === 'bottom'
    return [
      {
        id: `shell.togglePanels${suffix}`,
        title: `View: Toggle ${label}`,
        ...(bottom ? { keybinding: 'mod+j' } : {}),
        when: regionKeys.available,
        location,
        run: (region) => region.toggle(),
      },
      {
        id: `shell.maximizePanels${suffix}`,
        title: `View: Toggle Maximized ${label}`,
        ...(bottom ? { keybinding: 'mod+shift+j' } : {}),
        when: regionKeys.visible,
        location,
        run: (region) => region.toggleMaximize(),
      },
    ]
  },
)

let commandsRegistered = false

/**
 * Push the region's commands into the platform registry once per session, like
 * the pane commands. They drive whichever region the mounted layout holds.
 *
 * @experimental
 */
export function usePanelCommands(): void {
  if (commandsRegistered) return
  commandsRegistered = true
  const platform = usePlatform()
  for (const spec of PANEL_COMMANDS) {
    if (platform.commands.some((c) => c.id === spec.id)) continue
    platform.commands.push({
      id: spec.id,
      title: spec.title,
      ...(spec.keybinding ? { keybinding: spec.keybinding } : {}),
      when: spec.when,
      run: () => {
        const region = activeRegions[spec.location].value
        if (region) spec.run(region)
      },
    })
  }
}

/**
 * The command ids, for tests and menus.
 *
 * @experimental
 */
export const PANEL_COMMAND_IDS = PANEL_COMMANDS.map((c) => c.id)
