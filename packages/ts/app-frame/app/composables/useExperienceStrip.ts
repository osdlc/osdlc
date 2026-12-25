/**
 * The experience strip — the experience axis, and where it lives.
 *
 * # It REPLACES the app sidebar; it does not sit beside it
 *
 * Measured at 1440px: sidebar 256 + scope pane 258 + Navigation 250 left ~660px
 * for the stage. The mocks have no app sidebar at all — their experience axis is
 * either a strip across the titlebar (icon-first, labels expanding on hover) or
 * a thin VS Code-style icon rail, both a fraction of 256px.
 *
 * So a host that adopts the strip renders NO `DsSidebar`. A host that does not
 * keeps the sidebar exactly as it was — see {@link useExperienceStripEnabled}.
 *
 * # Two placements, per window, right-click to move
 *
 * `top` (the default) and `rail`. Moving between them goes through the shared
 * context-menu registry (`plugins/experience-strip.client.ts`), so the rows
 * arrive through the same public API a third party would use.
 *
 * # Persistence: the strip's own store, NOT `useAppearance`
 *
 * Appearance is app-wide and lands in one persisted blob; the strip position is
 * *per window*, so it gets its own store, keyed by window. Like the appearance
 * store it defaults to localStorage (the only backend every consumer has) and
 * is injectable ({@link setExperienceStripStore}), so a Tauri per-window store
 * can replace it without touching this file.
 *
 * Absence is the default, as everywhere else: no stored value ⇒ `top`.
 *
 * # Two LEVELS, because a standalone product has no experience axis
 *
 * A standalone product is "the same shell language minus the experience axis":
 * one experience, so its SUB-FUNCTIONS are the top-level tabs
 * (`m6-subfunctions.html`'s standalone window, which has no second row).
 *
 * That is a LEVEL on the same control, not a second control, so
 * `appConfig.shell.experienceStrip` is
 * `boolean | 'experiences' | 'sub-functions'` rather than a boolean plus a
 * sibling flag — `true` means `'experiences'`, absence means the 256px sidebar.
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import {
  activeModuleId,
  findModule,
  moduleSubFunctions,
  subFunctionRoute,
  type ModuleManifest,
  type SubFunctionDecl,
} from './useContributions'
// The WINDOW-scoped roster, not the raw registry: a module declaring
// `windows: ['workbench']` contributes no strip entry to a focused window.
// `useShellWindow` is what supplies the per-window key below.
import { useShellWindow, useWindowOwnedNav } from './useShellWindow'
import type { ShellChromeConfig } from './useShellChrome'
import { carriedModuleQuery } from './useSubFunction'
import { storageKey } from '../utils/storagePrefix'

/**
 * Across the titlebar (`top`) or a leftmost icon rail (`rail`).
 *
 * @experimental
 */
export type ExperienceStripPosition = 'top' | 'rail'

/**
 * Where the experience strip sits in a window whose user has not moved it.
 *
 * @experimental
 */
export const EXPERIENCE_STRIP_DEFAULT: ExperienceStripPosition = 'top'

/**
 * The context-menu `targetType` the placement rows are registered against.
 *
 * @experimental
 */
export const EXPERIENCE_STRIP_MENU = 'shell.experience-strip'

// ── Persistence ──────────────────────────────────────────────────────────

/**
 * The two operations the strip needs from a store. Mirrors the appearance store.
 *
 * @experimental
 */
export interface ExperienceStripStore {
  get(key: string): string | null
  set(key: string, value: string): void
}

/**
 * Storage key for one window. `windowId` is a real window id
 * (`ShellWindowContext.id`) — `'main'` is the workbench's, so it is the
 * default here for the same reason it is `MAIN_SHELL_WINDOW_ID` there.
 *
 * @experimental
 */
export function experienceStripKey(windowId = 'main'): string {
  return storageKey(`shell.strip.${windowId}`)
}

const localStorageStore: ExperienceStripStore = {
  get(key) {
    try {
      return globalThis.localStorage?.getItem(key) ?? null
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      globalThis.localStorage?.setItem(key, value)
    } catch {
      /* private mode, or no DOM: the position simply does not persist. */
    }
  },
}

let store: ExperienceStripStore = localStorageStore

/**
 * Swap the persistence backend (extension contract §2b.4).
 *
 * @experimental
 */
export function setExperienceStripStore(next: ExperienceStripStore | null): void {
  store = next ?? localStorageStore
}

function isPosition(value: unknown): value is ExperienceStripPosition {
  return value === 'top' || value === 'rail'
}

/**
 * The active placement for a window.
 *
 * Returns a `Ref`: `ShellLayoutControl` writes it directly (`strip = 'rail'`),
 * and the ◫ menu is one of the two ways the mock offers the move.
 *
 * `windowId` defaults to THIS window's id rather than to `'main'`. The position
 * is per window, so a literal default would key every window's value into the
 * workbench's slot and a focused window's move to the rail would follow the
 * workbench home. The parameter is for a host that wants to read another
 * window's placement.
 *
 * @experimental
 */
export function useExperienceStrip(windowId?: string): Ref<ExperienceStripPosition> {
  // Resolved once: the in-memory slot and the stored value must key off the
  // SAME window, or a read and a write would disagree about whose position
  // this is.
  const id = windowId ?? useShellWindow().value.id
  const key = experienceStripKey(id)
  const state = useState<ExperienceStripPosition>(`shell.strip.position.${id}`, () => {
    const stored = store.get(key)
    return isPosition(stored) ? stored : EXPERIENCE_STRIP_DEFAULT
  })

  // One writer, in one place: every setter (the ◫ menu, the right-click menu,
  // a host) goes through the ref, so persistence cannot be forgotten at a call
  // site. Armed ONCE per window — `useState` is shared, so a per-call watcher
  // would stack one writer per component that reads the position and would
  // outlive any component that unmounts.
  if (!wired.has(key)) {
    wired.add(key)
    watch(state, (next) => store.set(key, next))
  }

  return state
}

/** Windows whose persistence watcher is already armed. */
const wired = new Set<string>()

// ── Adoption ─────────────────────────────────────────────────────────────

/**
 * Which level of the experience axis the strip carries.
 *
 * @experimental
 */
export type ExperienceStripLevel = 'experiences' | 'sub-functions'

/**
 * What a host may put in `appConfig.shell.experienceStrip`.
 *
 * @experimental
 */
export type ExperienceStripSetting = boolean | ExperienceStripLevel

interface ShellAppConfig {
  shell?: {
    experienceStrip?: ExperienceStripSetting
    /** The prefix of the frame's localStorage keys. The default is `frame`. */
    storagePrefix?: string
    /**
     * The one experience a single-experience product is ABOUT. The frame's
     * index page walks there instead of listing cards, and the sub-function
     * strip falls back to it when the current route belongs to no module.
     */
    homeExperience?: string
    /**
     * Settings section ids this product leaves out of its Settings page (read
     * by `SettingsSurface` through `useSettingsSections`).
     */
    hiddenSettings?: string[]
    /**
     * The shape of the frame's five regions, read through
     * `useShellChrome`. Declared here so the whole `appConfig.shell` branch a
     * host may write is described in one place.
     */
    chrome?: ShellChromeConfig
    /**
     * True when the host's native window draws a macOS overlay title bar
     * (Tauri's `titleBarStyle: 'Overlay'`) instead of a stock decorated one.
     * Read through `useWindowOverlayTitlebar`, which the default layout passes
     * to `ShellTitlebar` as `overlay` so it reserves the OS's traffic-light
     * region as leading space rather than rendering under it.
     *
     * A separate flag from the window's own `tauri.conf.json`, deliberately:
     * that file is Rust/JSON the frame never reads, so a host states the fact
     * again here once its window config actually matches. Absence ⇒ false ⇒
     * (unless `chrome.titlebar` is `'merged'`) `ShellTitlebar` renders a
     * command deck under a separately OS-decorated window.
     */
    overlayTitlebar?: boolean
  }
}

function stripSetting(): ExperienceStripSetting | undefined {
  return (useAppConfig() as ShellAppConfig).shell?.experienceStrip
}

/**
 * Does this host render the strip instead of the app sidebar?
 *
 * Opt-in via `appConfig.shell.experienceStrip`, and OPT-IN is the load-bearing
 * half:  renders the frame's layout
 * and keeps its navigation in the sidebar. Flipping the default would delete
 * its navigation.
 *
 * Absence ⇒ `false` ⇒ the 256px sidebar. Any of
 * `true` / `'experiences'` / `'sub-functions'` ⇒ the strip.
 *
 * @experimental
 */
export function useExperienceStripEnabled(): ComputedRef<boolean> {
  return computed(() => stripSetting() !== undefined && stripSetting() !== false)
}

/**
 * Which level the strip carries. `true` is `'experiences'`.
 *
 * @experimental
 */
export function useExperienceStripLevel(): ComputedRef<ExperienceStripLevel> {
  return computed(() => (stripSetting() === 'sub-functions' ? 'sub-functions' : 'experiences'))
}

/**
 * The host's declared home experience, if it registered one.
 *
 * Not a route: a MODULE ID, so the frame resolves the route through
 * `moduleBaseRoute` and a module that declares its own `baseRoute` is followed
 * rather than guessed at.
 *
 * @experimental
 */
export function useHomeExperience(): ComputedRef<ModuleManifest | undefined> {
  return computed(() => findModule((useAppConfig() as ShellAppConfig).shell?.homeExperience))
}

/**
 * Does this host's native window draw a macOS overlay title bar?
 *
 * Opt-in via `appConfig.shell.overlayTitlebar`, the same idiom as
 * {@link useExperienceStripEnabled}; see that field's doc above for why it's
 * a separate flag from the window's own `tauri.conf.json`.
 *
 * @experimental
 */
export function useOverlayTitlebar(): ComputedRef<boolean> {
  return computed(() => (useAppConfig() as ShellAppConfig).shell?.overlayTitlebar === true)
}

/**
 * The settings section ids this host leaves out of its Settings page
 * (`appConfig.shell.hiddenSettings`). Empty when none are listed.
 *
 * @experimental
 */
export function useHiddenSettings(): ComputedRef<readonly string[]> {
  return computed(() => (useAppConfig() as ShellAppConfig).shell?.hiddenSettings ?? [])
}

// ── Entries ──────────────────────────────────────────────────────────────

/**
 * One entry on the strip: an experience, with its sub-functions attached.
 *
 * @experimental
 */
export interface ExperienceStripEntry {
  /** The nav row's route — also the entry's identity on the strip. */
  to: string
  label: string
  icon?: string
  order?: number
  moduleId: string
  /** The module's manifest, for callers that need its scope claim. */
  module: ModuleManifest | undefined
  /** Sub-functions, non-empty only on a module's own base-route entry. */
  subFunctions: SubFunctionDecl[]
  /**
   * Set only at `'sub-functions'` level: the sub-function this entry IS.
   *
   * Its presence is what tells a renderer that the entry is a second-level
   * tab — so activation is resolved against `?fn=` rather than against the
   * path (two entries on this strip share one path), and selecting it
   * `replace`s rather than pushes, exactly as the centre tabs do.
   */
  subFunctionId?: string
}

/**
 * The module a `'sub-functions'` strip is showing, resolved in three steps so
 * a host needs no extra configuration in the ordinary case:
 *
 *   1. the module owning the current route, when it declares sub-functions;
 *   2. else the declared `homeExperience`, when it declares sub-functions;
 *   3. else the first window-owned nav row whose module declares any.
 *
 * Total: with none of the three it returns `undefined` and the strip falls
 * back to the experience level, which is a visibly wrong-looking axis rather
 * than an empty titlebar.
 *
 * @experimental
 */
export function resolveStripModule(
  entries: readonly { moduleId: string; module: ModuleManifest | undefined }[],
  path: string,
  home: ModuleManifest | undefined,
): ModuleManifest | undefined {
  const fromRoute = findModule(activeModuleId(path))
  if (moduleSubFunctions(fromRoute).length) return fromRoute
  if (moduleSubFunctions(home).length) return home
  return entries.find((entry) => moduleSubFunctions(entry.module).length)?.module
}

/**
 * The strip's entries, derived from the SAME registry rows the sidebar
 * rendered — `contributes.nav`, ordered by `order`.
 *
 * Deriving from nav rather than from the module list is deliberate. A module
 * may contribute more than one nav row, and those rows are what the sidebar
 * showed; building the strip from module identities instead would silently drop
 * the extras and make the strip a lossy replacement for the thing it replaces.
 * Sub-functions attach to the row that IS the module's base route, so a module
 * with several rows does not grow several tab strips.
 *
 * @experimental
 */
export function useExperienceStripEntries(): ComputedRef<ExperienceStripEntry[]> {
  const nav = useWindowOwnedNav()
  const level = useExperienceStripLevel()
  const home = useHomeExperience()
  const route = useRoute()
  return computed(() => {
    const experiences = nav.value.map((row) => {
      const module = findModule(row.moduleId)
      return {
        to: row.to,
        label: row.label,
        icon: row.icon,
        order: row.order,
        moduleId: row.moduleId,
        module,
        subFunctions: row.isBase ? moduleSubFunctions(module) : [],
      }
    })

    if (level.value !== 'sub-functions') return experiences

    // The standalone shape: one experience, so ITS functions are the axis.
    const module = resolveStripModule(experiences, route.path, home.value)
    const fns = moduleSubFunctions(module)
    if (!module || !fns.length) return experiences

    const carry = carriedModuleQuery(route)
    return fns.map((fn, index) => ({
      to: subFunctionRoute(module, fn, carry),
      label: fn.title,
      icon: fn.icon,
      order: fn.order ?? index,
      moduleId: module.id,
      module,
      // A second-level entry has no third level under it.
      subFunctions: [],
      subFunctionId: fn.id,
    }))
  })
}

/**
 * The strip entry matching a route path; the longest matching `to` wins.
 *
 * @experimental
 */
export function activeStripEntry(
  entries: readonly ExperienceStripEntry[],
  path: string,
): ExperienceStripEntry | undefined {
  let best: ExperienceStripEntry | undefined
  for (const entry of entries) {
    const target = entry.to
    const matches = path === target || path.startsWith(`${target}/`)
    if (matches && (!best || target.length >= best.to.length)) best = entry
  }
  return best
}
