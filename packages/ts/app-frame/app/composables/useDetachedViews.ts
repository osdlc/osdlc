/* oxlint-disable no-console, unicorn/no-useless-spread -- the frame reports host contract violations on the console; a spread copy is a snapshot of a collection the loop changes */
import { reactive } from 'vue'
import {
  DEFAULT_INSTANCE_KEY,
  VIEW_QUERY,
  resolveWindowClose,
  sanitizeParams,
  viewItem,
  type FrameMessage,
  type DetachedViewRef,
} from '../utils/detachedView'
import { closeThisWindow } from '../utils/runtime'
import { createFrameBus, type FrameBus } from './useFrameBus'
import { permittedPanels, type PanelContribution } from './useContributions'
import {
  openShellWindow,
  browserWindowClosed,
  shellWindowId,
  shellWindowUrl,
  type OpenShellWindowOptions,
  type OpenShellWindowResult,
  closeShellWindow,
} from './useShellWindow'

/**
 * Detachable frames: a contributed panel moves into its own
 * window and back.
 *
 * Two roles, one protocol (`utils/detachedView.ts`, carried by `useFrameBus.ts`):
 *
 *   {@link createViewHost}      the MAIN window. Opens the window and keeps the
 *                               panel until the new window says `detached`.
 *   {@link createDetachedView}  the DETACHED window. Restores the panel's state,
 *                               reports its first paint, and docks or reports
 *                               `closed` on the way out.
 *
 * # The sequence
 *
 *   main                                   detached window
 *   ────                                   ───────────────
 *   serialize, entry = opening
 *   open window (state + t0 in the URL) ─▶ boots at /, walks to /view/<id>
 *   panel still shown                      restore(params), mount, first paint
 *   entry = detached, panel dropped   ◀─── `detached` (+ firstPaintAt)
 *   …
 *   restore(params), entry removed    ◀─── `dock` (+ serialized state), window closes
 *   or on a window close, by policy   ◀─── `closed` (+ serialized state)
 *                                        dock: restore(state); close: state discarded, panel renders fresh
 *
 * The panel leaves the main window ONLY on `detached`, so a window that fails to
 * open, or never paints, keeps the panel in the main window: an `opening` entry that is not
 * acknowledged within {@link DETACH_ACK_TIMEOUT_MS} is rolled back, and the
 * window it opened is closed (a slow window's late `detached`/`dock`/`closed`
 * then finds no entry and is dropped deliberately; there is nothing to apply).
 * A `dock` or `closed` that arrives while the entry is still `opening` only drops
 * the entry: the panel never left, so nothing is restored or discarded.
 *
 * A detached window can also go without a word: the browser dropped the message
 * it sent while closing. The main window watches the handle of
 * each window it opened in a browser, and one that has closed in silence gives its
 * panel back with the state it left with ({@link LOST_WINDOW_POLL_MS}).
 *
 * Rule: closing the MAIN window while views are
 * detached leaves the detached windows open. Nothing docks or closes them, so
 * `onWindowClose` applies only when a detached window itself closes.
 *
 * Both factories take their seams (bus, window open/close, clock) so a test can run
 * the two roles against an in-memory bus in one realm.
 */

/**
 * How long an unacknowledged detach is kept before it is rolled back.
 *
 * @experimental
 */
export const DETACH_ACK_TIMEOUT_MS = 10_000

/**
 * How often the main window checks that its detached browser windows are still
 * open. A window found closed on two checks in a row, so with time for its last
 * message to arrive, is taken as lost.
 *
 * @experimental
 */
export const LOST_WINDOW_POLL_MS = 1000

/**
 * `opening` the window is not acknowledged; `detached` it is.
 *
 * @experimental
 */
export type ViewStatus = 'opening' | 'detached'

/**
 * One detached view as the main window tracks it: which view it is, the window
 * it is in, and whether that window has acknowledged it.
 *
 * @experimental
 */
export interface ViewEntry extends DetachedViewRef {
  windowId: string
  status: ViewStatus
  /** Epoch ms at which detach ran: the start of the detach-time measurement. */
  t0: number
}

/**
 * One detach's time, as the detach budget defines it: `ms = firstPaintAt - t0`.
 * `tests/metrics/detach-metrics.md` defines both ends and records the numbers.
 *
 * @experimental
 */
export interface DetachMeasurement extends DetachedViewRef {
  t0: number
  firstPaintAt: number
  ms: number
}

/**
 * What `detach` did. `opened` covers raising a window as well as opening one:
 * the panel's own window when it is already out, or a window for this view
 * left open by an earlier main window, which the host raises but does not track.
 *
 * @experimental
 */
export type DetachResult = 'opened' | 'failed' | 'unavailable'

/**
 * What {@link createViewHost} works with: the bus, the registered panels and a
 * way to open a window. The rest is optional, for tests and measurements.
 *
 * @experimental
 */
export interface ViewHostDeps {
  bus: FrameBus
  /** Every registered panel, detached or not. */
  panels: () => readonly PanelContribution[]
  openWindow: (options: OpenShellWindowOptions) => Promise<OpenShellWindowResult>
  /** Close a window the host opened (a rolled-back detach). Defaults to {@link closeShellWindow}. */
  closeWindow?: (id: string) => void | Promise<void>
  /**
   * Whether a window the host opened has closed; undefined when that cannot be
   * known. Defaults to the browser window's own handle.
   */
  windowClosed?: (id: string) => boolean | undefined
  now?: () => number
  ackTimeoutMs?: number
  onMeasurement?: (measurement: DetachMeasurement) => void
}

/**
 * The main window's side of detached views: detach a panel, and ask which ones
 * are out. {@link useViewHost} returns this window's.
 *
 * @experimental
 */
export interface ViewHost {
  readonly entries: Readonly<Record<string, ViewEntry>>
  /**
   * True while the WHOLE panel is out of the region: its default instance's
   * window is acknowledged `detached`. A detached sub-view (a tab) does not hide
   * the panel; see {@link ViewHost.hiddenInstances}.
   */
  isHidden(panelId: string): boolean
  /** Instance keys of `panelId` whose windows are acknowledged `detached`, reactive. */
  hiddenInstances(panelId: string): string[]
  /**
   * Whether `instanceKey` of the panel can leave. The whole panel (the default
   * key) cannot while any of its instances is out, and a sub-view cannot while the
   * whole panel or the same sub-view is.
   */
  canDetach(panelId: string, instanceKey?: string): boolean
  detach(panelId: string, instanceKey?: string): Promise<DetachResult>
  measurements: readonly DetachMeasurement[]
  /**
   * Called with the panel's id once a view is back by "Move Back", or because its
   * window was lost, so the region can show it. Not for a window closed by hand.
   * Returns the unsubscribe.
   */
  onMovedBack(listener: (panelId: string) => void): () => void
  /** Stop listening, drop the listeners, cancel ack timers and lost-window checks, and close the bus. */
  dispose(): void
}

function panelNamed(host: ViewHostDeps, id: string): PanelContribution | undefined {
  return host.panels().find((panel) => panel.id === id)
}

/**
 * Create the main window's half of the detach protocol. `detach` opens a window
 * for a panel, and the panel leaves the main window only once that window
 * reports that it is on screen. A window that does not report within
 * `ackTimeoutMs` ({@link DETACH_ACK_TIMEOUT_MS} by default) is closed, and the
 * panel stays.
 *
 * An app calls {@link useViewHost}. Call this with your own `deps` to test the
 * protocol, and `dispose` the result.
 *
 * @experimental
 */
export function createViewHost(deps: ViewHostDeps): ViewHost {
  const now = deps.now ?? Date.now
  const ackTimeout = deps.ackTimeoutMs ?? DETACH_ACK_TIMEOUT_MS
  const entries = reactive<Record<string, ViewEntry>>({})
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const measurements: DetachMeasurement[] = []

  const clearTimer = (item: string) => {
    const timer = timers.get(item)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(item)
  }
  /** The state each detached view left with, for a window that is lost. */
  const leftWith = new Map<string, Record<string, string>>()
  const movedBack = new Set<(panelId: string) => void>()
  const windowClosed = deps.windowClosed ?? browserWindowClosed
  const closeWindow = deps.closeWindow ?? closeShellWindow
  /** Give up on an unacknowledged window: close it, so no orphan outlives its entry. */
  const rollback = (item: string) => {
    const entry = entries[item]
    forget(item)
    if (!entry) return
    Promise.resolve(closeWindow(entry.windowId)).catch((error) =>
      console.error('[view] closing a rolled-back window failed:', error),
    )
  }
  const forget = (item: string) => {
    clearTimer(item)
    leftWith.delete(item)
    delete entries[item]
  }
  /** Restore a view and show it: `dock`, or a lost window. */
  const moveBack = (item: string, entry: ViewEntry, params: Record<string, string>) => {
    restoreInto(panelNamed(deps, entry.contribution), entry, params)
    forget(item)
    for (const listener of movedBack) listener(entry.contribution)
  }
  /** Watch a detached window whose handle says it is open: closed on two checks in a row gives the panel back. */
  const watchForLoss = (item: string) => {
    const windowId = entries[item]!.windowId
    if (windowClosed(windowId) !== false) return
    let missed = false
    const check = () => {
      const entry = entries[item]
      if (!entry) return
      if (windowClosed(windowId) !== true) missed = false
      else if (missed) {
        console.warn(`[view] the window of ${entry.contribution} closed without a word`)
        return moveBack(item, entry, leftWith.get(item) ?? {})
      } else missed = true
      timers.set(item, setTimeout(check, LOST_WINDOW_POLL_MS))
    }
    timers.set(item, setTimeout(check, LOST_WINDOW_POLL_MS))
  }
  const restoreInto = (
    panel: PanelContribution | undefined,
    entry: ViewEntry,
    params: Record<string, string>,
  ) => {
    try {
      panel?.restore?.(params, entry.instanceKey)
    } catch (error) {
      console.error(`[view] restore failed for ${entry.contribution}:`, error)
    }
  }

  const unsubscribe = deps.bus.subscribe((message: FrameMessage) => {
    const item = viewItem(message.contribution, message.instanceKey)
    const entry = entries[item]
    // No entry (rolled back, docked, or never ours) or another window's id: drop.
    // The windowId is a predictable label, not a secret; the BroadcastChannel
    // reaches only same-origin contexts, and this match is a routing check.
    if (!entry || entry.windowId !== message.windowId) return
    const panel = panelNamed(deps, message.contribution)
    const params = sanitizeParams(message.params)

    if (message.type === 'detached') {
      if (entry.status !== 'opening') return
      clearTimer(item)
      entry.status = 'detached'
      watchForLoss(item)
      if (typeof message.firstPaintAt === 'number') {
        const measurement: DetachMeasurement = {
          contribution: entry.contribution,
          instanceKey: entry.instanceKey,
          t0: entry.t0,
          firstPaintAt: message.firstPaintAt,
          ms: message.firstPaintAt - entry.t0,
        }
        measurements.push(measurement)
        deps.onMeasurement?.(measurement)
      }
      return
    }

    // A window that docks or closes before its `detached` ack never took the
    // panel: drop the entry and leave the main window's panel alone.
    if (entry.status === 'opening') {
      forget(item)
      return
    }

    // Restore BEFORE forgetting the entry: forgetting puts the panel (or tab)
    // back in the region, and it should mount into the restored state once.
    if (message.type === 'dock') return moveBack(item, entry, params)

    // `closed`: the window went away without docking.
    let policy
    try {
      policy = resolveWindowClose(panel?.onWindowClose)
    } catch (error) {
      console.error(`[view] onWindowClose failed for ${entry.contribution}:`, error)
      policy = resolveWindowClose(undefined)
    }
    if (policy === 'dock') {
      restoreInto(panel, entry, params)
      forget(item)
    } else {
      // `close`: the state is discarded. The panel returns to the region and
      // renders fresh; `restore` is not called with the old state. The panel
      // finishes what the state meant through `onWindowDiscard`, and that runs
      // BEFORE the entry is forgotten (the mirror of dock's restore-before-forget):
      // forgetting puts the panel back in the region, and it must mount into the
      // already-reset state, not the old one (which would attach to sessions a
      // `kill` policy then ends).
      try {
        panel?.onWindowDiscard?.(entry.instanceKey, params)
      } catch (error) {
        console.error(`[view] onWindowDiscard failed for ${entry.contribution}:`, error)
      }
      forget(item)
    }
  })

  return {
    entries,
    measurements,
    isHidden(panelId) {
      return Object.values(entries).some(
        (entry) =>
          entry.contribution === panelId &&
          entry.instanceKey === DEFAULT_INSTANCE_KEY &&
          entry.status !== 'opening',
      )
    },
    hiddenInstances(panelId) {
      return Object.values(entries)
        .filter((entry) => entry.contribution === panelId && entry.status !== 'opening')
        .map((entry) => entry.instanceKey)
    },
    canDetach(panelId, instanceKey = DEFAULT_INSTANCE_KEY) {
      const panel = panelNamed(deps, panelId)
      if (panel?.detachable !== true) return false
      const mine = Object.values(entries).filter((entry) => entry.contribution === panelId)
      if (instanceKey === DEFAULT_INSTANCE_KEY) return mine.length === 0
      return !mine.some(
        (entry) => entry.instanceKey === DEFAULT_INSTANCE_KEY || entry.instanceKey === instanceKey,
      )
    },
    async detach(panelId, instanceKey = DEFAULT_INSTANCE_KEY) {
      const panel = panelNamed(deps, panelId)
      if (!panel?.detachable || !panel.serialize) return 'unavailable'
      const item = viewItem(panelId, instanceKey)
      const existing = entries[item]
      if (existing) {
        // Its window has closed. Raising it would open a blank window under its
        // name, which then looks open to `watchForLoss`.
        if (existing.status === 'detached' && windowClosed(existing.windowId)) return 'unavailable'
        // Already out (or on its way): raise its window rather than open a second.
        // An empty url never navigates an existing named window.
        await deps.openWindow({ id: existing.windowId, url: '', title: panel.title })
        return 'opened'
      }
      const t0 = now()
      let params: Record<string, string>
      try {
        params = sanitizeParams(panel.serialize(instanceKey))
      } catch (error) {
        console.error(`[view] serialize failed for ${panelId}:`, error)
        return 'unavailable'
      }
      const windowId = shellWindowId('surface', item)
      entries[item] = {
        contribution: panelId,
        instanceKey,
        windowId,
        status: 'opening',
        t0,
      }
      leftWith.set(item, params)
      const result = await deps.openWindow({
        id: windowId,
        url: shellWindowUrl('surface', item, '/', {
          [VIEW_QUERY.state]: JSON.stringify(params),
          [VIEW_QUERY.t0]: String(t0),
        }),
        title: panel.title,
        width: 900,
        height: 600,
      })
      if (result === 'failed') {
        forget(item)
        return 'failed'
      }
      if (result === 'focused') {
        // A window with this label already existed: left open by an earlier
        // main window, since a reload keeps detached windows open. A raise does
        // not reload it, so it never sends `detached`, and arming the rollback
        // would close a window the person is using. Nor is it adopted: its state
        // was never serialized from this window, so docking or discarding it
        // here would overwrite this window's live panel. Drop the entry; the
        // panel stays here, and that window's later `dock`/`closed` find no
        // entry and are dropped, as they were before this detach.
        forget(item)
        return 'opened'
      }
      // The ack may already have arrived while the open promise settled.
      if (entries[item]?.status === 'opening') {
        timers.set(
          item,
          setTimeout(() => rollback(item), ackTimeout),
        )
      }
      return 'opened'
    },
    onMovedBack(listener) {
      movedBack.add(listener)
      return () => void movedBack.delete(listener)
    },
    dispose() {
      unsubscribe()
      movedBack.clear()
      deps.bus.close()
      for (const item of [...timers.keys()]) clearTimer(item)
    },
  }
}

// ── The detached window's half ──────────────────────────────────────────────

/**
 * What {@link createDetachedView} works with: the bus, the registered panels,
 * the view this window was opened for and the state it was handed.
 *
 * @experimental
 */
export interface DetachedViewDeps {
  bus: FrameBus
  panels: () => readonly PanelContribution[]
  /** This window's id (its Tauri label, or its `window.open` name). */
  windowId: string
  view: DetachedViewRef
  /** The state the source window serialized, from the boot query. */
  params: Record<string, string>
  closeWindow: () => void
  now?: () => number
  /**
   * Storage that survives a reload of THIS window (its `sessionStorage`). Once
   * the window hands the view back (`dock` or `closed`) it records the detach it
   * handed back here, so a reload of the same boot URL does not take the view
   * again. Absent, or failing, = no record, and a reload behaves as a new boot.
   */
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  /**
   * The detach this window was opened for: the boot URL's `view.t0`. The record
   * holds it, so a new detach that reuses this window (same id, new `t0`) is not
   * mistaken for a reload. Absent (an opener that stamps no `t0`) = no record.
   */
  detachedAt?: string
}

/**
 * The detached window's side of one view: restore its state, report that it is
 * on screen, and hand it back. {@link useDetachedView} returns this window's.
 *
 * @experimental
 */
export interface DetachedView {
  readonly panel: PanelContribution | undefined
  /**
   * True when this window already handed the view back in an earlier load of the
   * same boot URL: a reload after `pagehide` reported `closed`. The main window
   * has the panel again, so this window must not restore or show it; `restore`,
   * `reportPainted` and `unload` then do nothing, and `dock` only closes the
   * window.
   */
  readonly released: boolean
  /** Apply the carried state. Run once, before the panel's component mounts. */
  restore(): void
  /** The panel is on screen: report it to the main window. */
  reportPainted(): void
  /**
   * Serialize, tell the main window to restore the panel, and close this window.
   * A released window has nothing to hand back: it only closes.
   */
  dock(): void
  /**
   * The window is going away. Unless it already docked, tell the main window it
   * closed (carrying the final state), then release the bus. Idempotent.
   */
  unload(): void
}

/**
 * Create the detached window's half of the protocol for one view. Call
 * `restore` before the panel's component mounts and `reportPainted` once it
 * shows. `dock` hands the view back and closes the window, and `unload` is for
 * a window that is going away.
 *
 * An app calls {@link useDetachedView}, which runs `unload` by itself on
 * `pagehide`. Call this with your own `deps` to test the protocol.
 *
 * @experimental
 */
export function createDetachedView(deps: DetachedViewDeps): DetachedView {
  const now = deps.now ?? Date.now
  const findPanel = () => deps.panels().find((candidate) => candidate.id === deps.view.contribution)
  let docked = false
  let unloaded = false
  // One record per view in the window, holding the `t0` of the detach it last
  // handed back: a later detach overwrites it rather than adding another.
  const releasedKey = `frame.view.released:${deps.windowId}:${viewItem(
    deps.view.contribution,
    deps.view.instanceKey,
  )}`
  const detachedAt = deps.detachedAt
  const readReleased = (): boolean => {
    if (detachedAt === undefined) return false
    try {
      return deps.storage?.getItem(releasedKey) === detachedAt
    } catch {
      return false
    }
  }
  const markReleased = () => {
    if (detachedAt === undefined) return
    try {
      deps.storage?.setItem(releasedKey, detachedAt)
    } catch (error) {
      console.error('[view] recording the hand-back failed:', error)
    }
  }
  const released = readReleased()

  const message = (
    type: FrameMessage['type'],
    extra: Partial<FrameMessage> = {},
  ): FrameMessage => ({
    type,
    contribution: deps.view.contribution,
    instanceKey: deps.view.instanceKey,
    windowId: deps.windowId,
    ...extra,
  })
  const currentParams = (): Record<string, string> => {
    try {
      return sanitizeParams(findPanel()?.serialize?.(deps.view.instanceKey))
    } catch (error) {
      console.error(`[view] serialize failed for ${deps.view.contribution}:`, error)
      return deps.params
    }
  }

  return {
    get panel() {
      return findPanel()
    },
    released,
    restore() {
      if (released) return
      try {
        findPanel()?.restore?.(deps.params, deps.view.instanceKey)
      } catch (error) {
        console.error(`[view] restore failed for ${deps.view.contribution}:`, error)
      }
    },
    reportPainted() {
      if (released) return
      deps.bus.send(message('detached', { firstPaintAt: now() }))
    },
    dock() {
      if (docked || unloaded) return
      docked = true
      if (released) {
        // Left open, this window is the one a later detach on desktop only
        // focuses (`openShellWindow` does not navigate an existing label): that
        // detach would leave the panel in the main window and raise this empty one.
        this.unload()
        deps.closeWindow()
        return
      }
      deps.bus.send(message('dock', { params: currentParams() }))
      this.unload()
      deps.closeWindow()
    },
    unload() {
      if (unloaded) return
      unloaded = true
      // A docked window already said so; any other way out reports `closed`,
      // except for a contribution this window never had: the main window never
      // hid a panel for it, so there is nothing to restore. A window that already
      // handed the view back, in an earlier load, says nothing again.
      if (!released) {
        if (!docked && findPanel()) deps.bus.send(message('closed', { params: currentParams() }))
        if (docked || findPanel()) markReleased()
      }
      deps.bus.close()
    },
  }
}

// ── The per-window singletons ───────────────────────────────────────────────

declare global {
  interface Window {
    __frameMetrics?: { detach?: DetachMeasurement[] } & Record<string, unknown>
  }
}

let host: ViewHost | null = null
let openWindowOverride: ViewHostDeps['openWindow'] | null = null

/**
 * Replace how the singleton host opens a window, or restore the default with
 * `null`. For a host whose windows are not served at `/` (a Storybook static
 * build addresses its stories by `iframe.html?id=`), and for tests. Releases the
 * current host so the next {@link useViewHost} picks it up.
 *
 * @experimental
 */
export function setViewWindowOpener(opener: ViewHostDeps['openWindow'] | null): void {
  openWindowOverride = opener
  resetViewHost()
}

/**
 * This window's view host: the main window's half of the protocol. Created on
 * first use and released with the page (`pagehide`), which is the main window's
 * unload cleanup: the bus channel closes and no ack timer outlives it.
 *
 * @experimental
 */
export function useViewHost(): ViewHost {
  if (host) return host
  const created = createViewHost({
    bus: createFrameBus(),
    panels: permittedPanels,
    openWindow: (options) => (openWindowOverride ?? openShellWindow)(options),
    onMeasurement(measurement) {
      if (typeof window === 'undefined') return
      const metrics = (window.__frameMetrics ??= {})
      ;(metrics.detach ??= []).push(measurement)
    },
  })
  host = created
  if (typeof window !== 'undefined') {
    // A bfcache-bound page (`persisted`) keeps its host: it can be restored.
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) releaseViewHost(created)
    })
  }
  return created
}

function releaseViewHost(which: ViewHost): void {
  which.dispose()
  if (host === which) host = null
}

/**
 * Release the host and its bus. For tests and {@link setViewWindowOpener}.
 *
 * @experimental
 */
export function resetViewHost(): void {
  if (host) releaseViewHost(host)
}

let detached: DetachedView | null = null

/**
 * The detached window's half, for the view this window IS. Created once per
 * window from its boot identity; `pagehide` runs the unload cleanup.
 *
 * @experimental
 */
export function useDetachedView(input: {
  windowId: string
  view: DetachedViewRef
  params: Record<string, string>
  /** The boot URL's `view.t0`; see {@link DetachedViewDeps.detachedAt}. */
  detachedAt?: string
}): DetachedView {
  if (detached) return detached
  const created = createDetachedView({
    bus: createFrameBus(),
    panels: permittedPanels,
    windowId: input.windowId,
    view: input.view,
    params: input.params,
    closeWindow: () => void closeThisWindow(),
    storage: windowSessionStorage(),
    detachedAt: input.detachedAt,
  })
  detached = created
  // `unload` is idempotent. A detached window that goes into the bfcache is
  // treated as closed: it reports `closed` (docking by default) and is not revived.
  // A reload is a `pagehide` too, so it reports `closed` the same way; the
  // record in `sessionStorage` is what stops the reloaded page taking the view
  // back (see `DetachedView.released`).
  window.addEventListener('pagehide', () => created.unload())
  return created
}

/** This window's `sessionStorage`, or undefined where reading it throws (a sandboxed frame). */
function windowSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

/**
 * The view this window is, once its route has created it; null in a workbench window.
 *
 * @experimental
 */
export function currentDetachedView(): DetachedView | null {
  return detached
}

/**
 * Forget the detached view without reporting. Test-only.
 *
 * @experimental
 */
export function resetDetachedView(): void {
  detached = null
}
