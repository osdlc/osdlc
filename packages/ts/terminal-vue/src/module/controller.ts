/**
 * The panel's state and logic: layout, sessions, settings, reattach after a reload and the
 * `TerminalService` over them. Vue-free; the panel component subscribes and
 * redraws, and the module's commands call it.
 */
import { moveItem, neighbourAfterClose, pushClosed } from './tabList.ts'
import type { TerminalClient } from '../core/client.ts'
import {
  EMPTY_LAYOUT,
  activateLeaf,
  activateTab,
  activeLeaf,
  addTab,
  findSession,
  focusStep,
  leaves,
  parseLayout,
  replaceTab,
  retainSessions,
  serializeLayout,
  sessionIds,
  splitActive,
  tabOnly,
  type LayoutState,
  type SplitDirection,
  type Tab,
} from '../core/layout.ts'
import { newId } from '../core/ids.ts'
import type { DetachedClose, SettingsStore } from '../core/settings.ts'
import type { TerminalViewHandle } from '../core/view.ts'
import { layoutFromParams, layoutParams, PANEL_INSTANCE, tabInstanceKey } from './detach.ts'
import { resolveProfileId } from './profile.ts'
import { TerminalHttpError } from '../core/ws-transport.ts'
import type { ExitInfo, Profile, SessionInfo, TerminalTransport } from '../core/transport.ts'
import type {
  DidOpenEvent,
  OpenedTerminal,
  OpenTerminalOptions,
  TerminalService,
} from './service.ts'

export interface SessionMeta {
  title: string
  cwd: string
  exited: boolean
}

export interface ControllerOptions {
  transport: TerminalTransport
  settings: SettingsStore
  /** Where the layout is kept for a reload; absent or throwing = not persisted. */
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  /** Names this window: the layout is stored per window. */
  windowKey: string
  /** Show the panel (and select it). Called by `open` and `focus`. */
  reveal(): void
  /** How long `sendText` waits for the panel to attach a session. */
  attachTimeoutMs?: number
  /**
   * This window is a detached view of the panel. Its layout comes from the
   * state it was opened with (`adopt`), never from the stored one, and it is not
   * stored: a window with the same id may open again later with other tabs.
   */
  detached?: boolean
  /**
   * The tab is drawn in its own window, not this one (the panel's
   * `detach.isTabHidden`). Focus steps pass over it. Default: none is.
   */
  isTabHidden?(tabId: string): boolean
}

/**
 * The storage key prefix under which a window's layout is saved.
 *
 * @experimental
 */
export const LAYOUT_STORAGE_PREFIX = 'osdlc.terminal.layout.v1:'

/** The prefix earlier releases wrote; read when the current key holds nothing. */
const LEGACY_LAYOUT_STORAGE_PREFIX = 'sdlc.terminal.layout.v1:'

/**
 * Whether a failed transport call means the host has no such session. Both
 * transports carry the host's `HostError` text (`no session <id>`): the HTTP
 * transport as a 404 `TerminalHttpError` whose message is the body's `error`,
 * Tauri as a bare string or an Error. A 404 with any other message (a missing
 * route, a proxy, a wrong base URL) is not this case.
 */
export function isNoSessionError(error: unknown): boolean {
  if (error instanceof TerminalHttpError && error.status !== 404) return false
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : ''
  return text.startsWith('no session ')
}

/**
 * The controller of the terminal panel.
 *
 * @experimental
 */
export interface TerminalController {
  readonly service: TerminalService
  readonly settings: SettingsStore
  readonly transport: TerminalTransport
  layout(): LayoutState
  meta(sessionId: string): SessionMeta | undefined
  subscribe(listener: () => void): () => void
  /**
   * Reattach after a reload: the stored layout, minus sessions the host no longer
   * runs. Stored sessions that have exited, and that no window is attached to,
   * are killed, so the host forgets them.
   */
  restore(): Promise<void>
  /**
   * The frame instance's state for `serialize`: this window's whole layout, or,
   * in the main window for a tab's key, just that tab. Flat strings.
   */
  serializeInstance(instanceKey: string): Record<string, string>
  /**
   * Apply a serialized instance (the frame's `restore`): a detached window takes
   * the layout as its own; the main window takes the whole panel back, or puts a
   * returning tab's tabs where it was. Sync, so the panel mounts into it;
   * sessions the host no longer runs are dropped once `list()` answers.
   */
  adopt(params: Record<string, string>, instanceKey: string): void
  /**
   * A detached window closed under the frame's `close` policy (the main window
   * got its final state): the layout here drops what it held (for the whole
   * panel, only terminals opened here meanwhile stay), and with `kill` those
   * sessions end. With `background` they keep running, unattached.
   */
  discard(
    instanceKey: string,
    params: Record<string, string>,
    setting: DetachedClose,
  ): Promise<void>
  /** Resolves once every session in the layout is attached, for the detached window's ready report. */
  whenLayoutAttached(): Promise<void>
  /** Running sessions no window shows: what `background` leaves behind. Never rejects. */
  background(): Promise<SessionInfo[]>
  /** Show an unattached session as a new tab. */
  reattach(sessionId: string): Promise<void>
  open(options?: OpenTerminalOptions): Promise<OpenedTerminal>
  /** Split the focused terminal. A new tab when there is none, or its tab is in a window of its own. */
  split(dir: SplitDirection, options?: OpenTerminalOptions): Promise<OpenedTerminal>
  /**
   * Kill the focused session (or `sessionId`) and drop it from the layout. The
   * host keeps a killed session, exited, until it is killed again, so once it
   * has exited it is killed once more (in the background). A session the host
   * no longer knows (another window already ended it) counts as gone: the tab is
   * dropped silently. Any other host failure keeps the tab (the
   * PTY may still run) and is logged; this never rejects.
   *
   * A tab left with no session goes on the reopen stack. When it was the active
   * tab, the shown tab to its right (else its left) becomes active.
   */
  kill(sessionId?: string): Promise<void>
  /**
   * The shell of a session drawn here exited. As the `closeOnExit` setting says,
   * its pane closes the way `kill` closes one (the host forgets the session, an
   * emptied tab goes on the reopen stack), or it stays, marked exited. Resolves
   * to whether the pane closed; never rejects.
   */
  sessionExited(sessionId: string, exit: ExitInfo): Promise<boolean>
  /** Kill every session in the tab `tabId`, as `kill` does for one. Never rejects. */
  closeTab(tabId: string): Promise<void>
  /**
   * Move a tab from `from` to `to`, indexes into the tabs not hidden (drawn in
   * another window, `isTabHidden`). Hidden tabs keep their slots. Stored with
   * the layout.
   */
  moveTab(from: number, to: number): void
  /** Whether `reopenClosed` has a closed tab to bring back. */
  canReopen(): boolean
  /**
   * Reopen the most recently closed tab where it was. A process cannot come
   * back, so this is a new shell in the tab's last cwd, with its title. Never
   * rejects.
   */
  reopenClosed(): Promise<void>
  /** Move focus through the leaves, skipping tabs `hidden` (drawn in another window). */
  focusStep(step: 1 | -1, hidden?: (tabId: string) => boolean): void
  activateTab(tabId: string): void
  activateLeaf(leafId: string): void
  /** The panel attached a client to a session. Returns the unregister. */
  registerClient(sessionId: string, client: TerminalClient): () => void
  registerView(sessionId: string, view: TerminalViewHandle): () => void
  /**
   * Whether this session was drawn here before, or came back from another window,
   * so drawing it is not opening it.
   */
  wasAttached(sessionId: string): boolean
  /** The view of the focused terminal, for clear, select-all and find. */
  activeView(): TerminalViewHandle | undefined
  report(sessionId: string, patch: Partial<SessionMeta>): void
  /** Whether a terminal has keyboard focus: drives the `terminalFocus` context key. */
  setFocused(focused: boolean): void
  focused(): boolean
  onFocusChange(listener: (focused: boolean) => void): () => void
  /** Ephemeral panel UI: the find bar and the performance readout. */
  ui(): { find: boolean; hud: boolean }
  setUi(patch: Partial<{ find: boolean; hud: boolean }>): void
  /**
   * Tear down: a spawn still pending kills its PTY and leaves the layout alone,
   * `sendText` waiters reject, and the listener sets are emptied. Idempotent.
   */
  dispose(): void
}

/** How long to wait for a closed window's attachments to drop, and the first poll gap. */
export const DETACH_SETTLE_MS = 3000
const DETACH_SETTLE_FIRST_MS = 100
/**
 * How long to wait for a killed session to exit before giving up on forgetting
 * it: the host sends SIGKILL 2 s after the SIGHUP, so the exit comes before this.
 */
export const KILL_FORGET_MS = 10_000

/** A closed tab, for reopen: its active pane's last cwd and title, and its index. */
interface ClosedTab {
  cwd: string | undefined
  title: string | undefined
  index: number
}

/**
 * The panel's state and logic: layout, sessions, settings, reattach and the service over them.
 *
 * @experimental
 */
export function createTerminalController(options: ControllerOptions): TerminalController {
  const { transport, settings } = options
  const storageKey = LAYOUT_STORAGE_PREFIX + options.windowKey
  let layout: LayoutState = EMPTY_LAYOUT
  const metas = new Map<string, SessionMeta>()
  const clients = new Map<string, TerminalClient>()
  const views = new Map<string, TerminalViewHandle>()
  /** Sessions a client here has attached to, or another window handed back; see `wasAttached`. */
  const attachedOnce = new Set<string>()
  const waiters = new Map<string, Array<() => void>>()
  const listeners = new Set<() => void>()
  const openListeners = new Set<(e: DidOpenEvent) => void>()
  const focusListeners = new Set<(f: boolean) => void>()
  /** Rejects every `sendText` still waiting for a client, and clears its timer. */
  const cancelWaits = new Set<() => void>()
  let disposed = false
  let focused = false
  let ui = { find: false, hud: false }
  const isHidden = (tabId: string) => options.isTabHidden?.(tabId) ?? false
  /** Closed tabs, newest last. Session-only, like the notes strip's. */
  let closed: ClosedTab[] = []

  const emit = () => {
    for (const l of listeners) l()
  }
  /**
   * The stored layout `restore` could not check because the host was
   * unreachable. Not shown, but written back with every change, so a reload once
   * the host is back still finds those tabs.
   */
  let unrestored: LayoutState | undefined
  /** What to store: the layout, after the unrestored tabs it does not hold. */
  function persisted(): LayoutState {
    if (!unrestored) return layout
    const here = new Set(sessionIds(layout))
    const kept = retainSessions(unrestored, (id) => !here.has(id))
    return { tabs: [...kept.tabs, ...layout.tabs], activeTab: layout.activeTab ?? kept.activeTab }
  }
  function setLayout(next: LayoutState): void {
    layout = next
    try {
      if (!options.detached) options.storage?.setItem(storageKey, serializeLayout(persisted()))
    } catch {
      // Not persisted; the panel still works.
    }
    emit()
  }

  /**
   * The host drops a closed window's attachments just after the window goes, so
   * a list taken at once still shows those sessions attached. Poll `list()` with
   * a short backoff until none of `ids` is, then tell subscribers so the
   * unattached list is read again. `DETACH_SETTLE_MS` is a wall-clock deadline
   * that also bounds each `list()` call, so a slow or hung host cannot hold the
   * poll open; the frame does not await `onWindowDiscard`, so window close is
   * never delayed either way.
   */
  async function settleDetached(ids: ReadonlySet<string>): Promise<void> {
    if (ids.size === 0) return
    const deadline = Date.now() + DETACH_SETTLE_MS
    const until = (ms: number) =>
      new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), ms))
    let delay = DETACH_SETTLE_FIRST_MS
    while (!disposed) {
      try {
        const listed = await Promise.race([transport.list(), until(deadline - Date.now())])
        if (listed === 'late') break
        if (!listed.some((s) => ids.has(s.id) && s.attachments > 0)) break
      } catch {
        break
      }
      const left = deadline - Date.now()
      if (left <= 0) break
      await until(Math.min(delay, left))
      delay *= 2
    }
    if (!disposed) emit()
  }

  /**
   * The host keeps a killed session, exited, until it is killed again (see
   * `SessionHost::kill` in terminal-host), and nothing here names it after the tab goes.
   * Poll `list()` until the session has exited, then kill it once more. Gives up
   * at `KILL_FORGET_MS`, when the host cannot be reached, or once it is gone.
   * It runs on after `dispose`: it only cleans up on the host.
   */
  async function forgetOnceExited(id: string): Promise<void> {
    const deadline = Date.now() + KILL_FORGET_MS
    let delay = DETACH_SETTLE_FIRST_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(delay, deadline - Date.now())))
      delay *= 2
      let session: SessionInfo | undefined
      try {
        session = (await transport.list()).find((s) => s.id === id)
      } catch {
        return
      }
      if (!session) return
      if (session.exit !== null) return void (await transport.kill(id).catch(() => {}))
    }
  }

  /**
   * Ask the host to forget the sessions in `ids` that `alive` lists as exited and
   * unattached. One a window is attached to (a detached window showing its final
   * screen, or a closing window the host has not dropped yet) is left alone: the
   * kill would cut that window off.
   */
  function forgetExited(alive: readonly SessionInfo[], ids: Iterable<string>): void {
    const exited = new Set(
      alive.filter((s) => s.exit !== null && s.attachments === 0).map((s) => s.id),
    )
    for (const id of ids) if (exited.has(id)) void transport.kill(id).catch(() => {})
  }

  /**
   * Focus the view of session `id`, now and once more after the UI has drawn the
   * change that made it active: a view in a tab (or a panel) that this change
   * shows sits in a hidden subtree until then, and the browser ignores a focus
   * there. The panel itself moves focus on a tab change only when focus is
   * already in it, so a caller outside the panel relies on this.
   */
  function focusView(id: string): void {
    views.get(id)?.focus()
    setTimeout(() => {
      if (!disposed) views.get(id)?.focus()
    }, 0)
  }

  /** Kill session `id` on the host. False when it may still run (logged). */
  async function end(id: string): Promise<boolean> {
    try {
      await transport.kill(id)
      void forgetOnceExited(id)
    } catch (error) {
      // Another window already ended it: gone is what the caller wanted.
      if (!isNoSessionError(error)) {
        // The PTY may still run: keep the tab so it can be killed again or
        // reattached after a reload, and say so.
        // oxlint-disable-next-line no-console
        console.warn(`[terminal] could not kill terminal ${id}`, error)
        return false
      }
    }
    return true
  }

  function closedRecord(tab: Tab, index: number): ClosedTab {
    const leaf = leaves(tab.root).find((l) => l.id === tab.activeLeaf) ?? leaves(tab.root)[0]
    const meta = leaf ? metas.get(leaf.sessionId) : undefined
    return { cwd: meta?.cwd || undefined, title: meta?.title || undefined, index }
  }

  /**
   * Drop the sessions in `ids` from the layout. A tab left empty goes on the
   * reopen stack; an active tab that goes hands over to its shown neighbour.
   */
  function dropSessions(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return
    const before = layout
    let next = retainSessions(before, (id) => !ids.has(id))
    const kept = new Set(next.tabs.map((t) => t.id))
    closed = pushClosed(
      closed,
      before.tabs.flatMap((tab, index) => (kept.has(tab.id) ? [] : [closedRecord(tab, index)])),
    )
    const was = before.activeTab
    if (was && !kept.has(was)) {
      const shown = before.tabs.filter((t) => t.id === was || !isHidden(t.id))
      const at = shown.findIndex((t) => t.id === was)
      const rest = shown.filter((t) => kept.has(t.id))
      const keptBefore = shown.slice(0, at).filter((t) => kept.has(t.id)).length
      const target = neighbourAfterClose(rest, keptBefore)
      if (target) next = activateTab(next, target.id)
    }
    for (const id of ids) {
      metas.delete(id)
      attachedOnce.delete(id)
    }
    setLayout(next)
  }

  let profilesCache: Promise<Profile[]> | undefined
  async function defaultProfileId(): Promise<string> {
    profilesCache ??= transport.profiles().catch((e) => {
      profilesCache = undefined
      throw e
    })
    return resolveProfileId(await profilesCache, settings.get().defaultProfile || undefined)
  }

  async function spawn(
    opts: OpenTerminalOptions,
    place: (sessionId: string) => LayoutState,
  ): Promise<OpenedTerminal> {
    // The host runs the profile and ignores the command when it is sent both.
    const profile = opts.command ? undefined : (opts.profile ?? (await defaultProfileId()))
    const info = await transport.spawn({
      ...(profile ? { profile } : {}),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.command ? { command: opts.command } : {}),
      ...(opts.args ? { args: opts.args } : {}),
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.title ? { title: opts.title } : {}),
    })
    if (disposed) {
      // The module went away while the host was starting this PTY: stop it
      // rather than leak it (and, once it has exited, have the host forget it),
      // and leave the layout and the panel alone.
      void transport.kill(info.id).then(
        () => forgetOnceExited(info.id),
        () => {},
      )
      throw new Error('the terminal module was disposed before the terminal started')
    }
    metas.set(info.id, { title: opts.title ?? info.title, cwd: info.cwd, exited: false })
    setLayout(place(info.id))
    if (opts.focus !== false) options.reveal()
    const event: DidOpenEvent = { sessionId: info.id, cwd: info.cwd, title: info.title }
    for (const l of openListeners) l(event)
    return { sessionId: info.id }
  }

  /**
   * Refresh the titles and cwds of sessions another window handed over (they
   * changed while drawn there, unseen here), and drop the ones the host no
   * longer runs (an exited, unattached one is also forgotten by the host). A host that
   * cannot be reached changes nothing.
   */
  async function learnSessions(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    let alive: SessionInfo[]
    try {
      alive = await transport.list()
    } catch {
      return
    }
    if (disposed) return
    const running = new Map(alive.filter((s) => s.exit === null).map((s) => [s.id, s]))
    for (const id of ids) {
      const info = running.get(id)
      if (info) metas.set(id, { title: info.title, cwd: info.cwd, exited: false })
    }
    forgetExited(alive, ids)
    const mine = new Set(ids)
    setLayout(retainSessions(layout, (id) => !mine.has(id) || running.has(id)))
  }

  /**
   * Sessions the whole panel took to its own window (`serializeInstance`). The
   * panel is not drawn here while it is out, but `open` still adds tabs here.
   * Cleared by `adopt` or `discard`. A detach the frame rolls back (the window
   * failed to open) leaves it set; that is harmless, because only a panel
   * `adopt`/`discard` reads it, and those follow a fresh `serializeInstance`,
   * which overwrites it.
   */
  let panelOut: ReadonlySet<string> | undefined
  /**
   * The terminals opened here while the whole panel was out, which no window
   * draws, as a layout of their own; it excludes what `back` holds. Clears the record.
   * A split made here in a tab that left keeps that tab's id, which `back` holds
   * too, so such a tab gets a fresh id.
   */
  function openedWhilePanelOut(back: LayoutState): LayoutState {
    const out = panelOut
    panelOut = undefined
    if (!out) return EMPTY_LAYOUT
    const returning = new Set(sessionIds(back))
    const opened = retainSessions(layout, (id) => !out.has(id) && !returning.has(id))
    const taken = new Set(back.tabs.map((t) => t.id))
    let activeTab = opened.activeTab
    const tabs = opened.tabs.map((tab) => {
      if (!taken.has(tab.id)) return tab
      const id = newId('t')
      if (activeTab === tab.id) activeTab = id
      return { ...tab, id }
    })
    return { tabs, activeTab }
  }

  const open = (opts: OpenTerminalOptions = {}) =>
    opts.split ? controller.split(opts.split, opts) : spawn(opts, (id) => addTab(layout, id))

  function whenAttached(sessionId: string): Promise<TerminalClient> {
    const have = clients.get(sessionId)
    if (have) return Promise.resolve(have)
    if (disposed) return Promise.reject(new Error('the terminal module was disposed'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cancelWaits.delete(cancel)
        waiters.set(
          sessionId,
          (waiters.get(sessionId) ?? []).filter((w) => w !== done),
        )
        reject(new Error(`terminal ${sessionId} was not attached in time`))
      }, options.attachTimeoutMs ?? 5000)
      const done = () => {
        clearTimeout(timer)
        cancelWaits.delete(cancel)
        resolve(clients.get(sessionId)!)
      }
      const cancel = () => {
        clearTimeout(timer)
        reject(new Error('the terminal module was disposed'))
      }
      cancelWaits.add(cancel)
      waiters.set(sessionId, [...(waiters.get(sessionId) ?? []), done])
    })
  }

  const service: TerminalService = {
    open,
    async sendText(sessionId, text, opts) {
      const client = await whenAttached(sessionId)
      client.input(opts?.execute ? `${text}\r` : text)
    },
    list: () => transport.list(),
    focus(sessionId) {
      const target = sessionId ? findSession(layout, sessionId)?.leaf : activeLeaf(layout)
      if (target) setLayout(activateLeaf(layout, target.id))
      options.reveal()
      const id = target?.sessionId
      if (id) focusView(id)
    },
    onDidOpen(listener) {
      openListeners.add(listener)
      return () => void openListeners.delete(listener)
    },
  }

  const controller: TerminalController = {
    service,
    settings,
    transport,
    layout: () => layout,
    meta: (id) => metas.get(id),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async restore() {
      if (options.detached) return
      let json: string | null | undefined
      try {
        json =
          options.storage?.getItem(storageKey) ??
          options.storage?.getItem(LEGACY_LAYOUT_STORAGE_PREFIX + options.windowKey)
      } catch {
        // Not readable: nothing to restore.
      }
      const stored = parseLayout(json)
      if (stored.tabs.length === 0) return
      let alive: SessionInfo[]
      try {
        alive = await transport.list()
      } catch {
        // The host is unreachable: show none of the stored tabs rather than dead
        // ones, but keep them in storage (`unrestored`), so a reload once the
        // host is back shows them. A terminal opened meanwhile was stored
        // without them: store it with them.
        unrestored = stored
        if (layout.tabs.length > 0) setLayout(layout)
        return
      }
      if (disposed) return
      forgetExited(alive, sessionIds(stored))
      const running = new Map(alive.filter((s) => s.exit === null).map((s) => [s.id, s]))
      for (const id of sessionIds(stored)) {
        const info = running.get(id)
        if (info) metas.set(id, { title: info.title, cwd: info.cwd, exited: false })
      }
      const restored = retainSessions(stored, (id) => running.has(id))
      // `list()` is async: a terminal opened meanwhile (ctrl+` pressed early) is
      // already in the layout. Keep it, after the restored tabs, and its tab active.
      setLayout(
        layout.tabs.length === 0
          ? restored
          : {
              tabs: [...restored.tabs, ...layout.tabs],
              activeTab: layout.activeTab ?? restored.activeTab,
            },
      )
    },
    serializeInstance(instanceKey) {
      if (options.detached) return layoutParams(layout)
      if (instanceKey === PANEL_INSTANCE) {
        // The frame serializes the whole panel only to move it out of this window.
        panelOut = new Set(sessionIds(layout))
        return layoutParams(layout)
      }
      const tab = layout.tabs.find((t) => tabInstanceKey(t.id) === instanceKey)
      return layoutParams(tab ? tabOnly(layout, tab.id) : EMPTY_LAYOUT)
    },
    adopt(params, instanceKey) {
      const incoming = layoutFromParams(params)
      if (options.detached) {
        setLayout(incoming)
        return void learnSessions(sessionIds(incoming))
      }
      // One split off in the other window was never drawn here, but is not new.
      for (const id of sessionIds(incoming)) attachedOnce.add(id)
      if (instanceKey === PANEL_INSTANCE) {
        const opened = openedWhilePanelOut(incoming)
        setLayout(
          opened.tabs.length === 0
            ? incoming
            : {
                tabs: [...incoming.tabs, ...opened.tabs],
                activeTab: incoming.activeTab ?? opened.activeTab,
              },
        )
      } else {
        const tab = layout.tabs.find((t) => tabInstanceKey(t.id) === instanceKey)
        setLayout(replaceTab(layout, tab?.id ?? instanceKey, incoming))
      }
      void learnSessions(sessionIds(incoming))
    },
    async discard(instanceKey, params, setting) {
      const gone = layoutFromParams(params)
      const ids = new Set(sessionIds(gone))
      // The panel returned to the region: empty (the whole panel, but for terminals
      // opened here meanwhile), or without the tab.
      if (instanceKey === PANEL_INSTANCE) setLayout(openedWhilePanelOut(gone))
      else {
        const tab = layout.tabs.find((t) => tabInstanceKey(t.id) === instanceKey)
        if (tab) setLayout(replaceTab(layout, tab.id, EMPTY_LAYOUT))
      }
      for (const id of ids) metas.delete(id)
      if (setting === 'background') await settleDetached(ids)
      if (setting !== 'kill') return
      if (ids.size === 0) {
        // The window died before it could serialize its layout: no ids to end.
        // oxlint-disable-next-line no-console
        console.warn('[terminal] kill on window close found no sessions; the window sent no state')
        return
      }
      // `controller.kill` tolerates a session already gone and never rejects.
      await Promise.all([...ids].map((id) => controller.kill(id)))
    },
    async whenLayoutAttached() {
      await Promise.all(sessionIds(layout).map((id) => whenAttached(id)))
    },
    async background() {
      try {
        const shown = new Set(sessionIds(layout))
        return (await transport.list()).filter(
          (s) => s.exit === null && s.attachments === 0 && !shown.has(s.id),
        )
      } catch {
        return []
      }
    },
    async reattach(sessionId) {
      const info = (await transport.list()).find((s) => s.id === sessionId && s.exit === null)
      if (!info || findSession(layout, sessionId)) return
      metas.set(info.id, { title: info.title, cwd: info.cwd, exited: false })
      // Asked for by name, as `open` is: its view takes the keyboard.
      attachedOnce.delete(sessionId)
      setLayout(addTab(layout, sessionId))
    },
    open,
    split: (dir, opts = {}) =>
      spawn(opts, (id) => {
        // A pane added to a tab drawn in another window would show nowhere, and
        // be lost when that window hands its own copy of the tab back.
        const { activeTab } = layout
        return activeTab !== undefined && isHidden(activeTab)
          ? addTab(layout, id)
          : splitActive(layout, dir, id)
      }),
    async kill(sessionId) {
      const id = sessionId ?? activeLeaf(layout)?.sessionId
      if (!id) return
      if (await end(id)) dropSessions(new Set([id]))
    },
    async sessionExited(sessionId, exit) {
      controller.report(sessionId, { exited: true })
      const { closeOnExit } = settings.get()
      const clean = exit.code === 0 && exit.signal === null
      if (closeOnExit === 'never' || (closeOnExit === 'onCleanExit' && !clean)) return false
      if (!(await end(sessionId))) return false
      if (!disposed) dropSessions(new Set([sessionId]))
      return true
    },
    async closeTab(tabId) {
      const tab = layout.tabs.find((t) => t.id === tabId)
      if (!tab) return
      const ids = leaves(tab.root).map((l) => l.sessionId)
      const ended = await Promise.all(ids.map(end))
      dropSessions(new Set(ids.filter((_, i) => ended[i])))
    },
    moveTab(from, to) {
      const drawn = layout.tabs.filter((t) => !isHidden(t.id))
      if (from === to || !drawn[from] || !drawn[to]) return
      const moved = moveItem(drawn, from, to)
      let next = 0
      const tabs = layout.tabs.map((t) => (isHidden(t.id) ? t : moved[next++]!))
      setLayout({ ...layout, tabs })
    },
    canReopen: () => closed.length > 0,
    async reopenClosed() {
      const last = closed.at(-1)
      if (!last) return
      closed = closed.slice(0, -1)
      try {
        const opts: OpenTerminalOptions = {
          ...(last.cwd ? { cwd: last.cwd } : {}),
          ...(last.title ? { title: last.title } : {}),
        }
        const { sessionId } = await spawn(opts, (id) => addTab(layout, id, last.index))
        service.focus(sessionId)
      } catch (error) {
        // The entry is gone either way; say so to subscribers (`canReopen`).
        emit()
        // oxlint-disable-next-line no-console
        console.warn('[terminal] could not reopen a closed terminal', error)
      }
    },
    focusStep(step, hidden = options.isTabHidden) {
      const next = focusStep(layout, step, hidden)
      setLayout(next)
      const id = activeLeaf(next)?.sessionId
      if (id) focusView(id)
    },
    activateTab: (tabId) => setLayout(activateTab(layout, tabId)),
    activateLeaf: (leafId) => setLayout(activateLeaf(layout, leafId)),
    registerClient(sessionId, client) {
      clients.set(sessionId, client)
      attachedOnce.add(sessionId)
      for (const w of waiters.get(sessionId) ?? []) w()
      waiters.delete(sessionId)
      return () => {
        if (clients.get(sessionId) === client) clients.delete(sessionId)
      }
    },
    registerView(sessionId, view) {
      views.set(sessionId, view)
      return () => {
        if (views.get(sessionId) === view) views.delete(sessionId)
      }
    },
    wasAttached: (sessionId) => attachedOnce.has(sessionId),
    activeView() {
      const id = activeLeaf(layout)?.sessionId
      return id ? views.get(id) : undefined
    },
    report(sessionId, patch) {
      const current = metas.get(sessionId)
      if (!current) return
      metas.set(sessionId, { ...current, ...patch })
      emit()
    },
    setFocused(next) {
      if (next === focused) return
      focused = next
      for (const l of focusListeners) l(next)
    },
    focused: () => focused,
    onFocusChange(listener) {
      focusListeners.add(listener)
      return () => void focusListeners.delete(listener)
    },
    ui: () => ui,
    setUi(patch) {
      ui = { ...ui, ...patch }
      emit()
    },
    dispose() {
      disposed = true
      for (const cancel of cancelWaits) cancel()
      cancelWaits.clear()
      waiters.clear()
      listeners.clear()
      openListeners.clear()
      focusListeners.clear()
    },
  }
  return controller
}
