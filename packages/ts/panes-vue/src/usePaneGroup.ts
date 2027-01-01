/**
 * Headless controller for a pane group.
 *
 * This is the "dumb" structural engine: it knows about regions, their sizing
 * modes, current widths, collapse state, a hidden flag and a focused flag —
 * nothing about what any region *means* and nothing about the keyboard. It
 * owns only transient structural state; initial sizes come in via config and
 * changes are observable, so a semantic layer above can supply/persist values
 * and bind keys to the imperative methods.
 *
 * Region identity is an opaque string id chosen by the caller.
 *
 * A group lays its regions out along one {@link PaneAxis}. Every size in this
 * file (`width`, `minWidth`, `railWidth`, `collapsedWidth`, `containerWidth`,
 * the `*WidthOf` accessors) is a length *along that axis*: pixels of width in a
 * `row` group, pixels of height in a `column` group. The names are the row
 * names.
 */
import { provide, inject, reactive, ref, watch, type InjectionKey, type Ref } from 'vue'
import {
  createPaneIndicatorPreference,
  createPaneIndicatorRegistry,
  DEFAULT_PANE_INDICATOR,
  resolvePaneIndicatorStyle,
  type PaneIndicatorDefinition,
  type PaneIndicatorId,
  type PaneIndicatorPreference,
  type PaneIndicatorRegistry,
} from './paneIndicators.ts'

/**
 * The direction a group lays its panes out along.
 * - `row`    — side by side, vertical dividers, sizes are widths (the default).
 * - `column` — stacked, horizontal dividers, sizes are heights.
 */
export type PaneAxis = 'row' | 'column'

/**
 * How a pane is sized along its group's axis (width in a row, height in a column).
 * - `fixed`      — always rendered at `width`; not user-resizable.
 * - `resizable`  — user-draggable; starts at `width`, floored at `minWidth`.
 * - `flex`       — fills remaining space; `minWidth` is enforced.
 */
export type PaneMode = 'fixed' | 'resizable' | 'flex'

/** One pane's configuration: its id, how it is sized, and whether it collapses. */
export interface PaneConfig {
  /** Opaque, caller-chosen id (e.g. 'rail', 'secondary', 'main', 'aux'). */
  id: string
  mode: PaneMode
  /**
   * fixed: the width, defaulting to {@link DEFAULT_FIXED_WIDTH}.
   * resizable: the initial width, defaulting to `minWidth`, or to 240 with
   * neither set. flex: not rendered; it only seeds the reference width
   * {@link PaneGroupController.expandedWidthOf} returns, with the same defaults.
   */
  width?: number
  /**
   * Minimum width in px when resizing (resizable) or hard floor (flex).
   * Defaults to 120. Unused by a fixed pane.
   */
  minWidth?: number
  /**
   * Width when collapsed, for indicator styles that declare none (the `rail`
   * built-in). Defaults to 44. Styles that declare a width (spine/tab/peek)
   * win over it.
   */
  railWidth?: number
  /**
   * Hard width when collapsed, in px. Outranks the indicator style — use it
   * with the `<paneId>-collapsed` slot, where the app (not the package) owns
   * what the collapsed strip contains and therefore how wide it must be.
   */
  collapsedWidth?: number
  /**
   * App-configured indicator style for this one pane (see
   * {@link resolvePaneIndicatorStyle} for where it sits in the precedence
   * chain). A user setting or per-pane override still outranks it.
   */
  indicator?: PaneIndicatorId
  /**
   * Purely presentational glyph rendered by indicator styles that show an icon,
   * and by the expand button beside a `<paneId>-collapsed` slot. A plain string so the package stays icon-library-free; apps wanting real
   * icon components use the `<paneId>-collapsed` slot instead. Defaults to the
   * expand chevron.
   */
  icon?: string
  /** Whether this pane can collapse to its indicator. */
  collapsible?: boolean
  /** Initial collapsed state. */
  collapsed?: boolean
  /** Initial hidden state. See {@link PaneRuntime.hidden}. */
  hidden?: boolean
  /**
   * Presentational label for the header, the indicator label and the override
   * menu. Defaults to the pane id.
   */
  title?: string
  /**
   * The edge the pane is docked on: 'end' for a pane at the right (the bottom
   * in a column), e.g. an aux panel. Sets which way the chevrons point, the
   * edge of the collapsed hairline and the side a peek opens toward.
   * Defaults to 'start'.
   */
  side?: 'start' | 'end'
  /**
   * Draw the focus ring while this pane holds focus. Defaults to true. A host
   * whose pane content draws its own focus turns it off; a reactive config
   * object can switch it at runtime.
   */
  focusRing?: boolean
  /**
   * Keep the pane's DOM while it is {@link PaneRuntime.hidden}. Off by default:
   * a hidden pane normally renders nothing, so its content unmounts and loses
   * its state. With `true` the pane stays mounted and is only taken out of
   * layout (`display: none`), which also removes it from the accessibility tree
   * and the tab order. Use it for a pane whose content must survive being hidden
   * and shown again (a maximize/restore that hides its neighbour). A hidden pane
   * still claims no size and has no divider beside it either way.
   *
   * Zero-size hazard: being `display: none`, a ResizeObserver inside the hidden
   * pane fires with 0x0, then again with the real size on show. Content that
   * fits itself on every callback (xterm's FitAddon, CodeMirror) should ignore
   * zero-size entries.
   */
  keepMounted?: boolean
  /**
   * Draw the pane's title/collapse header. Defaults to true; only a
   * `collapsible` pane ever has one. With `false` the pane has no header
   * strip, so the host supplies its own chrome inside the content; collapse
   * state, resizing, the collapsed indicator and divider keyboard behaviour
   * are unchanged. Collapse it through the controller
   * (`toggle`/`collapse`/`expand`); the collapsed indicator still expands it.
   */
  header?: boolean
}

/** A pane's live state: collapsed, hidden, focused, and its current size along the axis. */
export interface PaneRuntime {
  collapsed: boolean
  /**
   * Withheld entirely: no DOM (unless {@link PaneConfig.keepMounted}), no
   * reserved width, no divider beside it — as if the pane were not in `order`
   * at all. Distinct from `collapsed`, which still claims its indicator's
   * width. A caller toggles this for a pane it wants gone rather than shrunk;
   * `collapsed`, `width` and `preferredWidth` are untouched by it, so
   * `show(id)` restores exactly what was there before `hide(id)`.
   */
  hidden: boolean
  /**
   * Current size along the axis of a resizable pane; for an open one, what
   * `enforceConstraints()` solved from `preferredWidth`. A fixed pane renders
   * from its config `width` instead, and a flex pane uses this only as its
   * `expandedWidthOf` reference.
   */
  width: number
  /**
   * The size a resizable pane asks for. `width` is solved from it, so space a
   * collapse, a hide or a wider container frees goes back to the pane, and a
   * collapsed pane re-expands to it.
   */
  preferredWidth: number
  focused: boolean
}

/**
 * The imperative API of a pane group: read each pane's state and drive `toggle`, `resize`,
 * `focus`, `hide` and `show` from outside the component.
 */
export interface PaneGroupController {
  /** Pane ids in render order. */
  order: string[]
  configs: Record<string, PaneConfig>
  state: Record<string, PaneRuntime>
  /** The axis this group lays out along. Fixed for the controller's lifetime. */
  axis: PaneAxis
  /**
   * Measured extent of the group container along {@link axis} — its width in a
   * row, its height in a column (set by <PaneGroup> via ResizeObserver).
   */
  containerWidth: Ref<number>
  /** True while a divider drag is in progress (suppresses transitions). */
  isDragging: Ref<boolean>
  /** Pane id currently shown as a peek overlay, or null. */
  peeking: Ref<string | null>
  /**
   * Drawer mode, for a container too narrow to seat every pane. While it is on,
   * each collapsible pane is drawn folded and opens as an overlay over its
   * neighbours. `state[id].collapsed` and the widths are left alone, so turning
   * it off gives the layout back as it was. `<PaneGroup>`'s `drawers` prop
   * writes it.
   */
  drawers: Ref<boolean>

  /** Registered collapsed-pane indicator styles. */
  indicators: PaneIndicatorRegistry
  /**
   * The `{ default, overrides }` user state: the two most specific layers
   * {@link resolvePaneIndicatorStyle} walks.
   * Always reactive: a caller-supplied plain object is wrapped, so this is a
   * proxy over it rather than the object itself. Writes through the proxy reach
   * the caller's object, but a write made directly on that object is invisible
   * here. Write through the controller, or pass a
   * {@link createPaneIndicatorPreference} object, which is reactive already.
   */
  indicatorPreference: PaneIndicatorPreference
  /** The app-configuration layer: the group-wide default an app configures. */
  appIndicatorDefault: Ref<PaneIndicatorId | null>

  /** Width a pane occupies while collapsed, per its resolved indicator style. */
  collapsedWidthOf(id: string): number
  /**
   * Reference size of the expanded pane, and the default size of its peek
   * overlay: a fixed pane's width; a resizable pane's preferred width or a flex
   * pane's seeded `width`, floored at its minimum. Not a flex pane's live size.
   */
  expandedWidthOf(id: string): number
  minWidthOf(id: string): number
  /**
   * Largest size a resizable pane can take without overflowing the container,
   * with every other pane left at its current size. `Infinity` before the
   * container is measured.
   */
  maxWidthOf(id: string): number
  isResizable(id: string): boolean
  /**
   * Whether a pane is drawn folded: the user collapsed it, or {@link drawers}
   * folds it. True while its overlay is open. A pane with no other pane left on
   * screen to lay it over is not folded by drawer mode, e.g. a maximized one.
   */
  isFolded(id: string): boolean
  /**
   * Size of a pane's drawer: its expanded size, less where the container is too
   * small for that. A strip of the page always stays free to tap on.
   */
  drawerWidthOf(id: string): number

  /** Register an indicator style (delegates to `indicators.register`). */
  registerIndicator(definition: PaneIndicatorDefinition): () => void
  /** The style id resolved for a pane across every precedence layer. */
  indicatorStyleOf(id: string): PaneIndicatorId
  /** The style a pane would resolve to with its per-pane override ignored. */
  inheritedIndicatorStyleOf(id: string): PaneIndicatorId
  /** The resolved style definition for a pane. */
  resolveIndicator(id: string): PaneIndicatorDefinition
  /** Set (or clear, with `null`) the user-level default style. */
  setIndicatorDefault(style: PaneIndicatorId | null): void
  /** Set a per-pane user override — survives later changes to the default. */
  setIndicatorOverride(paneId: string, style: PaneIndicatorId): void
  /** Drop a per-pane override so the pane follows the default again. */
  clearIndicatorOverride(paneId: string): void
  /**
   * Open the peek overlay for a pane, closing any other (`null` only closes).
   * No-op for a pane that is not collapsed or is hidden: it has nothing to peek.
   */
  setPeeking(id: string | null): void

  /**
   * Collapse or expand a pane and focus it. No-op for a hidden pane. In drawer
   * mode it opens or closes the pane's overlay and leaves `collapsed` alone.
   */
  toggle(id: string): void
  collapse(id: string): void
  expand(id: string): void
  /** Withhold a pane until {@link show}. See {@link PaneRuntime.hidden}. */
  hide(id: string): void
  /** Clear {@link hide} — the pane renders again exactly as it was left. */
  show(id: string): void
  /** Resize a resizable pane (clamped to its minimum). No-op for other modes. */
  resize(id: string, width: number): void
  /**
   * Make the width every open resizable pane has now its preferred width.
   * A divider drag calls it first so it starts from the layout on screen; see
   * `applyDividerDrag` in `dividerDrag.ts`.
   */
  commitWidths(): void
  /**
   * Mark a pane focused (exclusive). Purely a visual flag — no DOM focus here.
   * No-op for a hidden pane, which is never focused.
   */
  focus(id: string): void

  /**
   * Solve resizable sizes from their preferred sizes, shrinking them only as
   * far as needed so the group never overflows the container along its axis.
   */
  enforceConstraints(): void
}

const DEFAULT_RAIL = 44
const DEFAULT_MIN = 120
const DIVIDER_W = 5
/** What a drawer leaves of the page, at least. The size of a touch target. */
const DRAWER_GAP = 44

/**
 * Width a `fixed` pane occupies when its config declares no `width`. The
 * constraint engine, `expandedWidthOf` and <Pane>'s own style all read it, so
 * the space reserved for such a pane is the space it renders at.
 * @experimental
 */
export const DEFAULT_FIXED_WIDTH = 200

/**
 * Injection key under which a `PaneGroup` provides its controller.
 * @experimental
 */
export const PaneGroupKey: InjectionKey<PaneGroupController> = Symbol('pane-group')

/**
 * Optional configuration for a pane group. Everything here has a working
 * default, so `createPaneGroup(panes)` alone is a complete call.
 */
export interface PaneGroupOptions {
  /** Layout axis. Defaults to `'row'`. */
  axis?: PaneAxis
  /**
   * Extra indicator styles to register on top of the built-ins — the
   * registration seam an app uses instead of a hardcoded enum.
   */
  indicators?: PaneIndicatorDefinition[]
  /** Register *only* these styles, replacing the built-ins entirely. */
  replaceBuiltInIndicators?: boolean
  /** App-configuration layer: the group-wide default indicator style. */
  indicatorDefault?: PaneIndicatorId | null
  /**
   * The user-state object to read and write. Pass your own to own persistence;
   * omit it and the group keeps its own. See
   * {@link PaneGroupController.indicatorPreference} for the wrapping rules.
   */
  indicatorPreference?: PaneIndicatorPreference
}

/**
 * Build a pane-group controller outside a component, for logic that has no `PaneGroup`
 * to expose one, such as tests or a keyboard registry created before mount.
 */
export function createPaneGroup(
  panes: PaneConfig[],
  options: PaneGroupOptions = {},
): PaneGroupController {
  const axis: PaneAxis = options.axis ?? 'row'
  const order = panes.map((p) => p.id)
  const configs: Record<string, PaneConfig> = {}
  const state = reactive<Record<string, PaneRuntime>>({})

  for (const p of panes) {
    configs[p.id] = p
    const configured = p.width ?? p.minWidth ?? 240
    // A resizable pane renders no narrower than its minimum (and resize()
    // floors it there), so a configured or restored width below it starts at it.
    const initial =
      p.mode === 'resizable' ? Math.max(configured, p.minWidth ?? DEFAULT_MIN) : configured
    state[p.id] = {
      collapsed: p.collapsed ?? false,
      hidden: p.hidden ?? false,
      width: initial,
      preferredWidth: initial,
      focused: false,
    }
  }

  const containerWidth = ref(0)
  const isDragging = ref(false)
  const peeking = ref<string | null>(null)
  const drawers = ref(false)

  const indicators = createPaneIndicatorRegistry(
    options.replaceBuiltInIndicators ? (options.indicators ?? []) : undefined,
  )
  if (!options.replaceBuiltInIndicators) {
    for (const definition of options.indicators ?? []) indicators.register(definition)
  }
  const indicatorPreference = reactive(
    options.indicatorPreference ?? createPaneIndicatorPreference(),
  )
  const appIndicatorDefault = ref<PaneIndicatorId | null>(options.indicatorDefault ?? null)

  const minWidthOf = (id: string) => configs[id]?.minWidth ?? DEFAULT_MIN
  const isResizable = (id: string) => configs[id]?.mode === 'resizable'
  /**
   * Drawer mode folds this pane. It needs another pane on screen to be laid
   * over: while a host maximizes one, by hiding the rest, that pane is the page.
   */
  const isDrawer = (id: string) =>
    drawers.value &&
    !!configs[id]?.collapsible &&
    order.some((k) => !configs[k]!.collapsible && !state[k]!.hidden)
  /**
   * Collapsed *as rendered*. <Pane>'s style only swaps in the collapsed width
   * for a `collapsible` pane, so a config setting `collapsed` without it still
   * paints at its mode width — the width the engine must therefore reserve.
   */
  const isCollapsed = (id: string) =>
    !!configs[id]?.collapsible && (!!state[id]?.collapsed || isDrawer(id))

  function resolveFor(id: string, withOverride: boolean): PaneIndicatorId {
    return resolvePaneIndicatorStyle(
      {
        // `?? null` on the two indexed reads: both layers are optional and
        // nullable, and the resolver walks the chain on truthiness, so null
        // and undefined pick the same layer. Under exactOptionalPropertyTypes
        // only null is assignable.
        override: withOverride ? (indicatorPreference.overrides[id] ?? null) : null,
        userDefault: indicatorPreference.default,
        paneConfig: configs[id]?.indicator ?? null,
        appDefault: appIndicatorDefault.value,
        packageDefault: DEFAULT_PANE_INDICATOR,
      },
      (styleId) => indicators.has(styleId),
    )
  }

  const indicatorStyleOf = (id: string) => resolveFor(id, true)
  const inheritedIndicatorStyleOf = (id: string) => resolveFor(id, false)

  function resolveIndicator(id: string): PaneIndicatorDefinition {
    const styleId = indicatorStyleOf(id)
    return indicators.get(styleId) ?? { id: styleId, label: styleId, icon: true, showLabel: true }
  }

  function setPeeking(id: string | null) {
    if (id !== null && (!isCollapsed(id) || state[id]!.hidden)) return
    peeking.value = id
  }

  // A drawer has no meaning outside its mode, nor a hover peek inside it.
  watch(
    drawers,
    () => {
      setPeeking(null)
      enforceConstraints()
    },
    { flush: 'sync' },
  )

  function setIndicatorDefault(style: PaneIndicatorId | null) {
    indicatorPreference.default = style
    setPeeking(null)
    enforceConstraints()
  }

  function setIndicatorOverride(paneId: string, style: PaneIndicatorId) {
    indicatorPreference.overrides[paneId] = style
    setPeeking(null)
    enforceConstraints()
  }

  function clearIndicatorOverride(paneId: string) {
    delete indicatorPreference.overrides[paneId]
    setPeeking(null)
    enforceConstraints()
  }

  /**
   * Collapsed width: an explicit `collapsedWidth` (the custom-collapsed-slot
   * escape hatch) outranks the indicator style's width, which outranks the
   * pane's legacy `railWidth`.
   */
  function collapsedWidthOf(id: string): number {
    const cfg = configs[id]
    if (cfg?.collapsedWidth != null) return cfg.collapsedWidth
    const width = resolveIndicator(id).width
    if (width != null) return width
    return cfg?.railWidth ?? DEFAULT_RAIL
  }

  function expandedWidthOf(id: string): number {
    const cfg = configs[id]
    const s = state[id]
    if (!cfg || !s) return DEFAULT_MIN
    if (cfg.mode === 'fixed') return cfg.width ?? DEFAULT_FIXED_WIDTH
    if (cfg.mode === 'resizable') return Math.max(s.preferredWidth, minWidthOf(id))
    return Math.max(s.width, minWidthOf(id))
  }

  function drawerWidthOf(id: string): number {
    const wanted = expandedWidthOf(id)
    if (!containerWidth.value) return wanted
    const folded = order
      .filter((k) => isCollapsed(k) && !state[k]!.hidden)
      .reduce((sum, k) => sum + collapsedWidthOf(k), 0)
    return Math.max(0, Math.min(wanted, containerWidth.value - folded - DRAWER_GAP))
  }

  function focus(id: string) {
    if (state[id]?.hidden) return
    for (const k of order) state[k]!.focused = k === id
  }

  function resize(id: string, width: number) {
    if (!isResizable(id)) return
    const clamped = Math.max(width, minWidthOf(id))
    state[id]!.width = clamped
    state[id]!.preferredWidth = clamped
    enforceConstraints()
  }

  function expand(id: string) {
    if (!configs[id]?.collapsible) return
    state[id]!.collapsed = false
    if (peeking.value === id) peeking.value = null
    if (isResizable(id)) state[id]!.width = state[id]!.preferredWidth
    enforceConstraints()
  }

  function collapse(id: string) {
    if (!configs[id]?.collapsible) return
    state[id]!.collapsed = true
    state[id]!.focused = false
    enforceConstraints()
  }

  function hide(id: string) {
    const s = state[id]
    if (!s || s.hidden) return
    s.hidden = true
    s.focused = false
    if (peeking.value === id) peeking.value = null
    enforceConstraints()
  }

  function show(id: string) {
    const s = state[id]
    if (!s || !s.hidden) return
    s.hidden = false
    enforceConstraints()
  }

  function toggle(id: string) {
    // A hidden pane keeps exactly what hide() left, so show() can restore it.
    if (state[id]?.hidden) return
    if (isDrawer(id)) setPeeking(peeking.value === id ? null : id)
    else if (state[id]?.collapsed) expand(id)
    else collapse(id)
    focus(id)
  }

  /**
   * Count dividers that will actually render (mirrors <PaneGroup>'s rule).
   * That rule is the raw `collapsed` flag as well as `isCollapsed`: <PaneGroup>
   * drops the divider beside any pane flagged collapsed, collapsible or not.
   * A hidden pane is skipped outright: it is not in the row at all, so the
   * panes either side of it are adjacent and pair with each other.
   */
  function countDividers(): number {
    const visible = order.filter((id) => !state[id]!.hidden)
    let n = 0
    for (let i = 0; i < visible.length - 1; i++) {
      const a = visible[i]!
      const b = visible[i + 1]!
      if (state[a]!.collapsed || state[b]!.collapsed) continue
      if (isCollapsed(a) || isCollapsed(b)) continue
      if (isResizable(a) || isResizable(b)) n++
    }
    return n
  }

  /**
   * Space consumed by everything that isn't an active resizable pane.
   * Collapse wins over mode — `flex` included: a collapsed pane is its
   * indicator strip whatever it was sized as expanded. A hidden pane
   * reserves nothing at all — it is skipped before the mode check runs.
   */
  function reservedWidth(): number {
    let reserved = 0
    for (const id of order) {
      if (state[id]!.hidden) continue
      const c = configs[id]!
      if (isCollapsed(id)) reserved += collapsedWidthOf(id)
      else if (c.mode === 'fixed') reserved += c.width ?? DEFAULT_FIXED_WIDTH
      else if (c.mode === 'flex') reserved += minWidthOf(id)
    }
    return reserved + countDividers() * DIVIDER_W
  }

  /** Resizable panes that currently claim their own size. */
  const activeResizable = () =>
    order.filter((id) => isResizable(id) && !isCollapsed(id) && !state[id]!.hidden)

  function maxWidthOf(id: string): number {
    const cw = containerWidth.value
    if (!cw) return Infinity
    let others = 0
    for (const k of activeResizable()) if (k !== id) others += state[k]!.width
    return cw - reservedWidth() - others
  }

  function commitWidths() {
    for (const id of activeResizable()) state[id]!.preferredWidth = state[id]!.width
  }

  /**
   * A pure function of the preferred sizes and the container: it starts from
   * `preferredWidth`, never from the last solved `width`, so a pane an earlier
   * overflow squeezed gets its size back once the space is free again.
   */
  function enforceConstraints() {
    const cw = containerWidth.value
    if (!cw) return

    const available = cw - reservedWidth()
    const active = activeResizable()
    const mins = active.map((id) => minWidthOf(id))
    const targets = active.map((id, i) => Math.max(state[id]!.preferredWidth, mins[i]!))
    const total = targets.reduce((a, b) => a + b, 0)
    if (total <= available) {
      active.forEach((id, i) => (state[id]!.width = targets[i]!))
      return
    }

    const minSum = mins.reduce((a, b) => a + b, 0)

    if (available <= minSum) {
      active.forEach((id, i) => (state[id]!.width = mins[i]!))
      return
    }

    // Share the space above the minimums in proportion to each pane's slack
    // (preferred - min): a pane gives up space in proportion to what it asks
    // for above its floor, so none ends up wider than its preference. Every
    // target is at or above its minimum, so slackSum = total - minSum > extra.
    const extra = available - minSum
    const slacks = targets.map((t, i) => t - mins[i]!)
    const slackSum = slacks.reduce((a, b) => a + b, 0)
    active.forEach((id, i) => {
      state[id]!.width = mins[i]! + Math.floor((extra * slacks[i]!) / slackSum)
    })
  }

  // A style change can change every collapsed width, and an open peek overlay
  // would be left sized/positioned against the old one. The style can change
  // without going through the setters above: a write to the preference object,
  // registerIndicator() or its disposer, or the app-default ref. Watching the
  // resolved style and width of every pane catches all of them. `sync` so a
  // bare controller (no component, no scheduler tick) re-fits on the write.
  // The watcher stops with the effect scope the controller is created in
  // (<PaneGroup>'s setup). Created outside one, it lives as long as the
  // reactive sources it reads; all but a caller-passed indicatorPreference
  // belong to the controller.
  watch(
    () => order.map((id) => `${indicatorStyleOf(id)}:${collapsedWidthOf(id)}`).join('|'),
    () => {
      setPeeking(null)
      enforceConstraints()
    },
    { flush: 'sync' },
  )

  return {
    order,
    configs,
    state,
    axis,
    containerWidth,
    isDragging,
    peeking,
    drawers,
    indicators,
    indicatorPreference,
    appIndicatorDefault,
    collapsedWidthOf,
    expandedWidthOf,
    minWidthOf,
    maxWidthOf,
    isResizable,
    isFolded: isCollapsed,
    drawerWidthOf,
    registerIndicator: (definition) => indicators.register(definition),
    indicatorStyleOf,
    inheritedIndicatorStyleOf,
    resolveIndicator,
    setIndicatorDefault,
    setIndicatorOverride,
    clearIndicatorOverride,
    setPeeking,
    toggle,
    collapse,
    expand,
    hide,
    show,
    resize,
    commitWidths,
    focus,
    enforceConstraints,
  }
}

/**
 * Create a controller and provide it to descendant panes and dividers.
 * @experimental
 */
export function providePaneGroup(
  panes: PaneConfig[],
  options: PaneGroupOptions = {},
): PaneGroupController {
  const controller = createPaneGroup(panes, options)
  provide(PaneGroupKey, controller)
  return controller
}

/**
 * Inject the controller provided by an ancestor `PaneGroup`.
 * @experimental
 */
export function usePaneGroup(): PaneGroupController {
  const controller = inject(PaneGroupKey)
  if (!controller) {
    throw new Error('usePaneGroup() must be called inside a <PaneGroup>.')
  }
  return controller
}
