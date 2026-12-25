/**
 * Pane SECTION registry — the same cross-boundary channel as
 * `usePaneRegistry`, for a region that holds several named things at once.
 *
 * `usePaneRegistry` maps a region to exactly ONE render fn, which is right for
 * a region whose whole job is showing the current view's content. A region
 * that stacks — a left column carrying a tree, a file browser and a git panel
 * together — needs a region to map to an ordered LIST instead, with each entry
 * carrying the title and collapse state that make it a section rather than a
 * run of rows. That is the only difference; registration, ownership and
 * cleanup work exactly the way the content registry's do, for the same reason
 * (Vue mounts the incoming page before unmounting the outgoing one).
 *
 * The two registries are independent. A region a page fills through
 * `<PaneContent>` keeps its single-filler contract untouched; a region a page
 * fills through `<PaneSection>` gets a stack. `layouts/default.vue` decides
 * which one wins where both are offered.
 *
 * Region identity is an opaque, caller-chosen string, matching `@osdlc/panes-vue`.
 * Section titles, icons and order come from the REGISTRANT: this module knows
 * nothing about what any host stacks here.
 */
import {
  provide,
  inject,
  reactive,
  toRaw,
  watch,
  type InjectionKey,
  type WatchStopHandle,
} from 'vue'
import type { PaneRegion, PaneRenderFn, PaneToken } from './usePaneRegistry'
import { storageKey } from '../utils/storagePrefix'

/**
 * One registered section of a region.
 *
 * @experimental
 */
export interface PaneSectionEntry {
  /** Stable, caller-chosen id. Unique within its region. */
  id: string
  /** The section's own heading, supplied by whoever registered it. */
  title: string
  /** Ascending sort key; ties break on `id` so ordering is never arbitrary. */
  order: number
  /** Optional icon name for the heading (a `UIcon` name). */
  icon?: string
  /** The section body, invoked as a functional component while expanded. */
  render: PaneRenderFn
}

/**
 * Reactive map from region id to that region's sections, kept in sort order.
 *
 * @experimental
 */
export type PaneSectionRegistry = Record<PaneRegion, PaneSectionEntry[]>

/**
 * Reactive per-section collapsed flags, `region → sectionId → collapsed`.
 *
 * Kept apart from the entry list because the two have different lifetimes: an
 * entry lives as long as the component that registered it, while a collapsed
 * flag has to outlive it — across a navigation, and across a reload.
 *
 * @experimental
 */
export type PaneSectionCollapse = Record<PaneRegion, Record<string, boolean>>

/**
 * The injection key of the {@link PaneSectionRegistry}.
 * {@link providePaneSections} provides under it.
 *
 * @experimental
 */
export const PaneSectionRegistryKey: InjectionKey<PaneSectionRegistry> =
  Symbol('pane-section-registry')
/**
 * The injection key of the {@link PaneSectionCollapse} flags, which
 * {@link providePaneSections} provides beside the sections.
 *
 * @experimental
 */
export const PaneSectionCollapseKey: InjectionKey<PaneSectionCollapse> =
  Symbol('pane-section-collapse')

/**
 * The pair provided to descendants: the sections, and their collapsed flags.
 *
 * @experimental
 */
export interface ProvidedPaneSections {
  /** Region → its ordered sections. */
  sections: PaneSectionRegistry
  /** Region → section id → collapsed. */
  collapse: PaneSectionCollapse
}

/**
 * The swappable persistence seam for collapsed flags, mirroring
 * `PanePersistenceStore` in `usePanePersistence`. One blob for every region,
 * because the map is tiny and a section id means nothing outside its region.
 *
 * @experimental
 */
export interface PaneSectionStore {
  /** The saved collapse map, or `null` when there is none / it is unreadable. */
  get(): PaneSectionCollapse | null
  /** Persist the whole collapse map, replacing any prior value. */
  set(value: PaneSectionCollapse): void
}

/** Storage key for the localStorage-backed store, under the panes namespace. */

/** Structural guard — reject anything that is not a plain object of objects. */
function isCollapseMap(value: unknown): value is PaneSectionCollapse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every(
    (region) => typeof region === 'object' && region !== null && !Array.isArray(region),
  )
}

/**
 * The default {@link PaneSectionStore}: JSON in `localStorage`. Defensive about
 * SSR and locked-down storage the same way `createLocalStoragePaneStore` is —
 * every failure degrades to a no-op or `null` rather than throwing.
 *
 * @experimental
 */
export function createLocalStorageSectionStore(
  key = storageKey('panes.sections'),
): PaneSectionStore {
  const storage = (): Storage | null => {
    try {
      return typeof window !== 'undefined' ? window.localStorage : null
    } catch {
      return null
    }
  }
  return {
    get() {
      const s = storage()
      if (!s) return null
      try {
        const raw = s.getItem(key)
        if (!raw) return null
        const parsed: unknown = JSON.parse(raw)
        return isCollapseMap(parsed) ? parsed : null
      } catch {
        return null
      }
    },
    set(value) {
      const s = storage()
      if (!s) return
      try {
        s.setItem(key, JSON.stringify(value))
      } catch {
        // Quota exceeded / serialization failure — drop the write silently.
      }
    },
  }
}

/**
 * Create an empty reactive section registry. Kept separate from
 * {@link providePaneSections} so the mechanism is unit-testable without a
 * component instance (mirrors `createPaneRegistry`).
 *
 * @experimental
 */
export function createPaneSectionRegistry(): PaneSectionRegistry {
  return reactive<PaneSectionRegistry>({})
}

/**
 * Create a reactive collapse map, seeded from `initial`.
 *
 * @experimental
 */
export function createPaneSectionCollapse(
  initial: PaneSectionCollapse | null = null,
): PaneSectionCollapse {
  return reactive<PaneSectionCollapse>(initial ? structuredClone(initial) : {})
}

/**
 * Write `collapse` back to `store` whenever it changes. Split out of
 * {@link providePaneSections} so the persistence half is exercisable without a
 * component instance. Synchronous on purpose: the map is a handful of booleans
 * a person toggles by hand, so there is nothing to debounce, and a reload that
 * follows a click immediately still restores what the click did.
 *
 * @experimental
 */
export function bindPaneSectionStore(
  collapse: PaneSectionCollapse,
  store: PaneSectionStore,
): WatchStopHandle {
  // Hand the store a plain snapshot, never the live proxy: a store that keeps
  // what it is given (an in-memory one, a test double) must not keep something
  // that keeps changing under it.
  return watch(collapse, () => store.set(structuredClone(toRaw(collapse))), {
    deep: true,
    flush: 'sync',
  })
}

/**
 * Create the section registry + collapse map and provide them to descendants.
 * Call once from the layout (the ancestor of `<NuxtPage>` and of the host
 * slots), which is also where the collapse map is hydrated from and written
 * back to `store`.
 *
 * Collapsed flags are stored per REGION, not per experience: a section id is
 * chosen by whoever registers it and is already scoped to its own host, so a
 * reader who folded Browse away has folded it away everywhere it appears.
 * Pane widths persist per experience (`usePanePersistence`) because a pane id
 * is shared by every experience and means something different in each.
 *
 * @experimental
 */
export function providePaneSections(
  store: PaneSectionStore = createLocalStorageSectionStore(),
): ProvidedPaneSections {
  const sections = createPaneSectionRegistry()
  const collapse = createPaneSectionCollapse(store.get())
  bindPaneSectionStore(collapse, store)
  provide(PaneSectionRegistryKey, sections)
  provide(PaneSectionCollapseKey, collapse)
  return { sections, collapse }
}

/**
 * Inject the pair provided by an ancestor that called {@link providePaneSections}.
 *
 * @experimental
 */
export function usePaneSections(): ProvidedPaneSections {
  const sections = inject(PaneSectionRegistryKey)
  const collapse = inject(PaneSectionCollapseKey)
  if (!sections || !collapse) {
    throw new Error(
      'usePaneSections() must be called under a component that called providePaneSections().',
    )
  }
  return { sections, collapse }
}

/**
 * A fresh registration identity. One per `<PaneSection>` instance.
 *
 * @experimental
 */
export function createPaneSectionToken(): PaneToken {
  return Symbol('pane-section')
}

/**
 * Region + section id → the token that currently owns that section.
 *
 * Outside the reactive registry for the reason `usePaneRegistry`'s owners map
 * is: ownership is bookkeeping between two components, nothing renders off it,
 * and a reactive write here would invalidate the stack's render effect on a
 * mount that changed nothing visible.
 */
const owners = new WeakMap<PaneSectionRegistry, Map<PaneRegion, Map<string, PaneToken>>>()

/** The per-section owner map for `region`, created on first use. */
function ownersOf(registry: PaneSectionRegistry, region: PaneRegion): Map<string, PaneToken> {
  let byRegion = owners.get(registry)
  if (!byRegion) {
    byRegion = new Map()
    owners.set(registry, byRegion)
  }
  let forRegion = byRegion.get(region)
  if (!forRegion) {
    forRegion = new Map()
    byRegion.set(region, forRegion)
  }
  return forRegion
}

/** Ascending `order`, ties broken on `id`, so two registrants never race the order. */
function bySortKey(a: PaneSectionEntry, b: PaneSectionEntry): number {
  return a.order - b.order || a.id.localeCompare(b.id)
}

/**
 * A region's sections in sort order — `[]` for a region nobody registered.
 *
 * @experimental
 */
export function sectionsOf(
  registry: PaneSectionRegistry,
  region: PaneRegion,
): readonly PaneSectionEntry[] {
  return registry[region] ?? []
}

/**
 * Take `region`'s `entry.id` slot for one `<PaneSection>` instance.
 *
 * Claiming is unconditional — the newest mount is the one the layout should be
 * showing — and replaces any entry already registered under that id, so a
 * navigation between two pages that both register `agent-manager` leaves one
 * section, not two.
 *
 * @experimental
 */
export function claimPaneSection(
  registry: PaneSectionRegistry,
  region: PaneRegion,
  token: PaneToken,
  entry: PaneSectionEntry,
): void {
  ownersOf(registry, region).set(entry.id, token)
  // Read the list back OUT of the reactive registry after seeding it: the value
  // of `registry[region] = []` is the raw array, and mutating that would leave
  // the stack's render effect unaware of everything but the very first entry.
  if (!registry[region]) registry[region] = []
  const list = registry[region]!
  const at = list.findIndex((existing) => existing.id === entry.id)
  if (at === -1) list.push(entry)
  else list[at] = entry
  list.sort(bySortKey)
}

/**
 * Give a section up, if `token` still owns it. An outgoing instance whose
 * successor has already claimed the same id does nothing at all — the same
 * mount-before-unmount race `releasePaneRegion` guards.
 *
 * @experimental
 */
export function releasePaneSection(
  registry: PaneSectionRegistry,
  region: PaneRegion,
  id: string,
  token: PaneToken,
): void {
  const map = ownersOf(registry, region)
  if (map.get(id) !== token) return
  map.delete(id)
  const list = registry[region]
  if (!list) return
  const at = list.findIndex((entry) => entry.id === id)
  if (at !== -1) list.splice(at, 1)
  if (list.length === 0) delete registry[region]
}

/**
 * Whether `id` is folded away in `region`. Unregistered flags read expanded.
 *
 * @experimental
 */
export function isSectionCollapsed(
  collapse: PaneSectionCollapse,
  region: PaneRegion,
  id: string,
): boolean {
  return collapse[region]?.[id] === true
}

/**
 * Fold `id` away, or open it.
 *
 * @experimental
 */
export function setSectionCollapsed(
  collapse: PaneSectionCollapse,
  region: PaneRegion,
  id: string,
  collapsed: boolean,
): void {
  // Read the per-region record back OUT of the reactive map after seeding it:
  // the value of `collapse[region] = {}` is the raw object, and writing a flag
  // straight onto that would set it where nothing is watching.
  if (!collapse[region]) collapse[region] = {}
  collapse[region]![id] = collapsed
}

/**
 * Flip one section's collapsed flag, leaving every other section's alone.
 *
 * @experimental
 */
export function toggleSectionCollapsed(
  collapse: PaneSectionCollapse,
  region: PaneRegion,
  id: string,
): void {
  setSectionCollapsed(collapse, region, id, !isSectionCollapsed(collapse, region, id))
}
