import { onScopeDispose, toValue, watch, type MaybeRefOrGetter } from 'vue'
// Type-only import: erased at transpile time, so importing this module (e.g.
// from a test) never loads `@osdlc/panes-vue`'s components. This
// is also the seam that keeps `@osdlc/panes-vue` storage-ignorant: the
// panes package is consumed here only as a shape, never the other way round.
import type { PaneConfig, PaneGroupController, PaneRuntime } from '@osdlc/panes-vue'
import { storageKey } from '../utils/storagePrefix'

/**
 * The persistable subset of a pane region's runtime state: its width and
 * collapsed flag only. Focus and the transient constraint-clamped width are
 * deliberately not persisted.
 *
 * @experimental
 */
export interface PaneRegionSnapshot {
  width?: number
  collapsed?: boolean
}

/**
 * A per-region snapshot, keyed by pane id (e.g. `secondary` / `main` / `aux`).
 *
 * @experimental
 */
export type PaneSnapshot = Record<string, PaneRegionSnapshot>

/**
 * The swappable persistence seam. A host can implement this against any
 * backend (settings transport, a remote store, an in-memory map for tests) and
 * inject it into {@link usePanePersistence} without touching `@osdlc/panes-vue`
 * or the composable internals — the composable only ever calls
 * `get`/`set`.
 *
 * @experimental
 */
export interface PanePersistenceStore {
  /** Return the snapshot saved under `key`, or `null` if none/unreadable. */
  get(key: string): PaneSnapshot | null
  /** Persist `snapshot` under `key`, replacing any prior value. */
  set(key: string, snapshot: PaneSnapshot): void
}

/** Structural guard — reject anything that isn't a plain snapshot object. */
function isSnapshot(value: unknown): value is PaneSnapshot {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The default {@link PanePersistenceStore}: JSON in `localStorage`, namespaced
 * by `prefix`. Defensive about SSR / absent storage even though the shell runs
 * `ssr: false` — every access is guarded and every failure (no window, quota,
 * malformed JSON) degrades to a no-op / `null` rather than throwing.
 *
 * @experimental
 */
export function createLocalStoragePaneStore(prefix = storageKey('panes.')): PanePersistenceStore {
  const storage = (): Storage | null => {
    try {
      return typeof window !== 'undefined' ? window.localStorage : null
    } catch {
      // Accessing `localStorage` can throw in locked-down environments.
      return null
    }
  }
  return {
    get(key) {
      const s = storage()
      if (!s) return null
      try {
        const raw = s.getItem(prefix + key)
        if (!raw) return null
        const parsed: unknown = JSON.parse(raw)
        return isSnapshot(parsed) ? parsed : null
      } catch {
        return null
      }
    },
    set(key, snapshot) {
      const s = storage()
      if (!s) return
      try {
        s.setItem(prefix + key, JSON.stringify(snapshot))
      } catch {
        // Quota exceeded / serialization failure — drop the write silently.
      }
    },
  }
}

/**
 * Merge a persisted snapshot onto base pane configs, producing hydrated configs
 * for the initial `<PaneGroup>` build. Pure: `base` is not mutated. Only
 * `width` (for resizable panes) and `collapsed` (for collapsible panes) are
 * overlaid — mode, minWidth, title, etc. always come from `base`. A `null`
 * snapshot returns clones of `base` unchanged.
 *
 * @experimental
 */
export function hydratePaneConfigs(
  base: PaneConfig[],
  snapshot: PaneSnapshot | null,
): PaneConfig[] {
  return base.map((config) => {
    const region = snapshot?.[config.id]
    const next: PaneConfig = { ...config }
    if (!region) return next
    if (typeof region.width === 'number' && config.mode === 'resizable') {
      next.width = region.width
    }
    if (typeof region.collapsed === 'boolean' && config.collapsible) {
      next.collapsed = region.collapsed
    }
    return next
  })
}

/**
 * Extract the persistable snapshot from a controller's reactive state. Pure and
 * Vue-free (takes plain records), so it is unit-testable without a controller.
 * Width is read from `preferredWidth` — the user's intended size, unaffected by
 * transient constraint clamping — and only for resizable panes; `collapsed`
 * only for collapsible panes.
 *
 * @experimental
 */
export function snapshotFromState(
  order: string[],
  configs: Record<string, PaneConfig>,
  state: Record<string, PaneRuntime>,
): PaneSnapshot {
  const snapshot: PaneSnapshot = {}
  for (const id of order) {
    const config = configs[id]
    const runtime = state[id]
    if (!config || !runtime) continue
    const region: PaneRegionSnapshot = {}
    if (config.mode === 'resizable') region.width = runtime.preferredWidth
    if (config.collapsible) region.collapsed = runtime.collapsed
    if (Object.keys(region).length > 0) snapshot[id] = region
  }
  return snapshot
}

/**
 * Derive a stable per-experience persistence key from a route path.
 *
 * Experiences own the `/apps/<id>` prefix, where `<id>` is the experience's
 * manifest id (`ModuleManifest.id` in `useContributions.ts`):
 * `/apps/notes/foo` -> `notes`. Every route within one experience shares one
 * saved layout. Shell routes outside `/apps` (`/settings`) key by their
 * top-level segment; the root path keys as `home`, so an experience id must
 * never be `home`.
 *
 * @experimental
 */
export function experienceKeyFromPath(path: string): string {
  const segments = path.split('/').filter(Boolean)
  if (segments[0] === 'apps' && segments[1]) return segments[1]
  return segments[0] ?? 'home'
}

/**
 * Apply a snapshot (or the declared base defaults, for unsaved regions) to a
 * live controller.
 *
 * `declared` is the host's own `PaneConfig[]`, keyed by id, and it is NOT
 * `controller.configs`: `createPaneGroup` copies whatever array `<PaneGroup>`
 * was handed, which is `hydrate()`'s output for whichever experience was open
 * at mount. Reading the fallback off the controller would make one experience's
 * restored 500px the baseline every unsaved experience resets to. Empty when
 * `hydrate()` was never called, in which case the controller's own config is
 * the only baseline there is.
 */
function applySnapshot(
  controller: PaneGroupController,
  snapshot: PaneSnapshot | null,
  declared: Record<string, PaneConfig>,
  excluded: ReadonlySet<string> = new Set(),
): void {
  for (const id of controller.order) {
    if (excluded.has(id)) continue
    const config = declared[id] ?? controller.configs[id]
    const runtime = controller.state[id]
    if (!config || !runtime) continue
    const region = snapshot?.[id]

    // Width: use the saved value, else fall back to the base config default so
    // an experience with no saved width resets to its baseline on switch.
    if (controller.isResizable(id)) {
      const width =
        typeof region?.width === 'number' ? region.width : (config.width ?? runtime.preferredWidth)
      controller.resize(id, width)
    }

    // Collapsed: saved value, else the base config default (default expanded).
    if (config.collapsible) {
      const want = region?.collapsed ?? config.collapsed ?? false
      if (want && !runtime.collapsed) controller.collapse(id)
      else if (!want && runtime.collapsed) controller.expand(id)
    }
  }
}

/**
 * Options of {@link usePanePersistence}: how long it waits before it saves, and
 * which panes it leaves alone.
 *
 * @experimental
 */
export interface UsePanePersistenceOptions {
  /** Debounce window for write-back, in ms. Defaults to 300. */
  debounceMs?: number
  /**
   * Pane ids that are not the experience's to persist, e.g. the frame's panel
   * regions, which keep one size for every experience under their own key. They
   * are left out of the snapshot and the switch-time apply; the caller seeds their
   * hydrated config itself (the layout overlays it on `hydrate`'s result).
   */
  exclude?: readonly string[]
}

/**
 * What {@link usePanePersistence} returns. Saving and switching happen by
 * themselves, so all that is left to the caller is to seed the panes.
 *
 * @experimental
 */
export interface PanePersistence {
  /**
   * Build the hydrated initial `PaneConfig[]` for the current experience by
   * merging its saved snapshot onto `base`. Call once at layout setup to seed
   * the hosted `<PaneGroup>`'s `panes` prop.
   *
   * It also records `base` as the DECLARED baseline an experience with no saved
   * layout resets to on an in-session switch — the controller cannot supply
   * that, since its configs are this call's own output. A later call REPLACES
   * that record rather than adding to it, so the baseline is always the latest
   * declaration in full. For a consumer that seeds `<PaneGroup>` itself and
   * never calls `hydrate`, and for a pane no declaration mentions, the live
   * controller config is the baseline.
   */
  hydrate(base: PaneConfig[]): PaneConfig[]
}

/**
 * Persist pane widths + collapsed state per experience, through a swappable
 * store, leaving `@osdlc/panes-vue` storage-free.
 *
 * @param controller   The hosted `<PaneGroup>`'s exposed controller, as a
 *   ref/getter that is `null` until the group mounts (e.g.
 *   `() => paneGroupRef.value?.controller ?? null`).
 * @param experienceId The current experience key (see {@link experienceKeyFromPath}),
 *   reactive so a live in-session experience switch is observed.
 * @param store        The persistence backend; defaults to the localStorage impl.
 * @param options      Debounce window and excluded panes; see {@link UsePanePersistenceOptions}.
 *
 * Responsibilities:
 *  - (a) `hydrate(base)` seeds the initial config for a reload restore.
 *  - (b) watches the controller's persistable state and writes it back
 *        (debounced), keyed by the *current* experience id.
 *  - (c) on an in-session experience switch (the group persists, never
 *        remounts), flushes the outgoing experience's pending write, then
 *        applies the incoming experience's saved snapshot to the live
 *        controller via `resize`/`collapse`/`expand` — so scoping is correct
 *        even without a remount.
 *
 * @experimental
 */
export function usePanePersistence(
  controller: MaybeRefOrGetter<PaneGroupController | null | undefined>,
  experienceId: MaybeRefOrGetter<string>,
  store: PanePersistenceStore = createLocalStoragePaneStore(),
  options: UsePanePersistenceOptions = {},
): PanePersistence {
  const debounceMs = options.debounceMs ?? 300
  const excluded = new Set(options.exclude ?? [])

  // The host's declared configs, captured by `hydrate`. See `applySnapshot`.
  const declared: Record<string, PaneConfig> = {}

  // (b) Debounced write-back. `pending` captures BOTH key and snapshot at
  // schedule time, so a switch mid-debounce still flushes to the right key.
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { key: string; snapshot: PaneSnapshot } | null = null

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (pending) {
      store.set(pending.key, pending.snapshot)
      pending = null
    }
  }

  function queueWrite(key: string, snapshot: PaneSnapshot): void {
    pending = { key, snapshot }
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(flush, debounceMs)
  }

  // Watch only the persistable projection of state, so focus changes (not
  // persisted) never trigger a write. Returns null while the controller is
  // unmounted; the `prev == null` guard skips the write on first resolution
  // (that value is the hydrated baseline, not a user edit).
  watch(
    () => {
      const c = toValue(controller)
      return c
        ? snapshotFromState(
            c.order.filter((id) => !excluded.has(id)),
            c.configs,
            c.state,
          )
        : null
    },
    (snapshot, prev) => {
      if (!snapshot || prev == null) return
      queueWrite(toValue(experienceId), snapshot)
    },
    { deep: true },
  )

  // (c) On experience switch, persist the old experience's pending edit, then
  // apply the new experience's saved snapshot to the live controller. Applying
  // mutates state, which the watcher above then re-persists under the new key —
  // harmless and idempotent, so no suppression flag is needed.
  watch(
    () => toValue(experienceId),
    (newId, oldId) => {
      if (newId === oldId) return
      flush()
      const c = toValue(controller)
      if (c) applySnapshot(c, store.get(newId), declared, excluded)
    },
  )

  onScopeDispose(flush)

  return {
    hydrate(base) {
      // Replaced, not merged: `base` is the whole of what the host declares,
      // so a pane it has stopped declaring must stop being a baseline.
      for (const id of Object.keys(declared)) delete declared[id]
      for (const config of base) declared[config.id] = { ...config }
      return hydratePaneConfigs(base, store.get(toValue(experienceId)))
    },
  }
}
