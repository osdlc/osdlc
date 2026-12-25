/**
 * The terminal as a frame module.
 *
 * `createTerminalModule` returns a plain manifest for `registerModule`. Everything
 * it needs from the frame comes in through `TerminalFrameHost` and the two
 * service keys, and the pure tab-list rules are in `./tabList.ts`,
 * so the module type-checks and runs without the frame itself, in an app, a story or a unit test. The structural types below are the slice of the frame's `ModuleContext`
 * and `ModuleManifest` the module uses; the frame's own types are assignable to them.
 */
import { moveTarget } from './tabList.ts'
import { activeLeaf } from '../core/layout.ts'
import { createKeyHandler } from '../core/keyHandler.ts'
import type { ChordCommand, PlatformChordAction } from '../core/keyPolicy.ts'
import { createSettingsStore, type DetachedClose, type SettingsStore } from '../core/settings.ts'
import type { TerminalTransport } from '../core/transport.ts'
import { createTerminalController, type TerminalController } from './controller.ts'
import { PANEL_INSTANCE, framePolicy, tabInstanceKey } from './detach.ts'
import { setTerminalRuntime, type TerminalRuntime } from './runtime.ts'
import type { OpenTerminalOptions, TerminalService } from './service.ts'

/**
 * The terminal module's id in the host frame.
 *
 * @experimental
 */
export const TERMINAL_MODULE_ID = 'terminal'
/**
 * The id of the terminal panel in the host frame.
 *
 * @experimental
 */
export const TERMINAL_PANEL_ID = 'terminal.panel'
/**
 * The context key this module owns: a terminal has keyboard focus.
 *
 * @experimental
 */
export const TERMINAL_FOCUS_KEY = 'terminalFocus'
/**
 * The frame's `APP_CHORDS_FOCUS_KEY` (`useTabSources.ts`): set with
 * `terminalFocus`, since a terminal hands the app's chords to the app and edits
 * no text, so the frame's move-tab chords run from it.
 */
export const APP_CHORDS_FOCUS_KEY = 'appChordsFocus'
/** True in a window that is a detached view of the panel. */
export const TERMINAL_DETACHED_KEY = 'terminalDetachedWindow'
/** The context-menu target type of a terminal tab; the subject is `{ tabId }`. */
export const TERMINAL_TAB_TARGET = 'terminal-tab'

/**
 * The frame's `ServiceKey<T>`: a frozen `{ name }`, identified by the object.
 *
 * @experimental
 */
export interface ServiceKeyLike<T> {
  readonly name: string
  readonly __service?: T
}

/**
 * The service keys the module provides and uses.
 *
 * @experimental
 */
export interface TerminalServiceKeys {
  service: ServiceKeyLike<TerminalService>
  /** Provided by the host (Tauri or WebSocket); the module waits for it. */
  transport: ServiceKeyLike<TerminalTransport>
}

/**
 * A command as the frame lists it for this window.
 *
 * @experimental
 */
export interface HostCommand extends ChordCommand {
  /** Run from the terminal's key handler, so always reached by its chord. */
  run(via?: 'keybinding'): void | Promise<void>
}

/**
 * What the module needs from the frame. The host application builds it.
 *
 * @experimental
 */
export interface TerminalFrameHost {
  /** The mounted bottom-panel region, or null when no layout has one. */
  panelRegion(): {
    readonly visible: boolean
    readonly activeId: string | undefined
    select(id: string): void
    toggle(): void
  } | null
  /**
   * The command this press runs in the frame, by the selection its own
   * dispatcher uses, with `context` laid over the context keys. Undefined for
   * none.
   */
  pickCommand(event: KeyboardEvent, context: Record<string, boolean>): HostCommand | undefined
  mac(): boolean
  /** Names this window for the stored layout. */
  windowKey(): string
  /**
   * The frame's detach seam. Absent where the frame cannot detach (a story
   * without a view host): the panel is then simply not detachable.
   */
  detach?: TerminalDetachHost
  /**
   * The frame's tab-source registry (`registerTabSource`), so the frame's
   * peer-tab commands (next, previous, close, reopen, move) act on the terminal
   * tabs while a terminal has focus. The host supplies the element. Absent: no
   * frame tab commands.
   */
  tabSource?(source: TerminalTabSource): () => void
  /** Open the frame's context menu for `targetType` at a point. Absent: no tab menu. */
  openContextMenu?(targetType: string, subject: unknown, x: number, y: number): void
  /**
   * The frame's cross-window bus (its shell channel): a published topic reaches
   * every other window of the app. Each window has its own settings store, so
   * without this a change made in one (the desktop Settings window) reaches the
   * others only when they reload.
   */
  shared?: {
    publish(topic: string): void
    subscribe(topic: string, handler: () => void): () => void
  }
}

/** The slice of the frame's `TabSource` the terminal fills in. */
export interface TerminalTabSource {
  id: string
  count(): number
  activeIndex(): number
  activate(index: number): void
  close(index: number): Promise<void>
  move(from: number, to: number): void
  reopen(): Promise<void>
  canReopen(): boolean
  subscribe(listener: () => void): () => void
}

/**
 * The shell-channel topic that says "the terminal settings in storage changed".
 *
 * @experimental
 */
export const TERMINAL_SETTINGS_TOPIC = 'settings.terminal'

/**
 * What detach needs from the frame's view host (`useViewHost()`), for the terminal panel.
 *
 * @experimental
 */
export interface TerminalDetachHost {
  /** This window is a detached view of the panel; undefined in the main window. */
  window(): { instanceKey: string } | undefined
  /** Whether `instanceKey` can leave the window now (the whole panel, or one tab). */
  canDetach(instanceKey: string): boolean
  detach(instanceKey: string): Promise<unknown>
  /** Instance keys whose windows are acknowledged: reactive when called inside a Vue effect. */
  hidden(): readonly string[]
}

/**
 * A context-menu target on which the module offers "Open in Terminal", and the directory it opens in.
 *
 * @experimental
 */
export interface OpenInTerminalTarget {
  /** The context-menu target type, e.g. a folder row. */
  targetType: string
  /** The directory a terminal should open in for this subject; undefined or empty hides the row. */
  cwd(subject: unknown): string | undefined
}

/** The frame's permission this module needs (the host's permission name). */
export type TerminalPermission = 'terminal'
const REQUIRES: readonly TerminalPermission[] = ['terminal']

/**
 * The slice of the frame's `ModuleContext` the module uses.
 *
 * @experimental
 */
export interface TerminalModuleContext {
  effect(fn: () => void | (() => void)): () => void
  registerCommand(command: {
    id: string
    title: string
    run: () => void | Promise<void>
    keybinding?: string | readonly string[] | { mac?: string | readonly string[]; default?: string }
    when?: string
  }): () => void
  registerContextKey(key: string, initial: boolean): { set(value: boolean): void }
  registerPanel(panel: {
    id: string
    title: string
    icon?: string
    location: 'bottom'
    component: unknown
    order?: number
    detachable?: boolean
    serialize?: (instanceKey: string) => Record<string, string>
    restore?: (params: Record<string, string>, instanceKey: string) => void
    onWindowClose?: () => 'dock' | 'close'
    onWindowDiscard?: (instanceKey: string, params: Record<string, string>) => void
    ready?: (instanceKey: string) => Promise<void>
  }): () => void
  registerSettings(section: {
    id: string
    title: string
    description?: string
    order?: number
    icon?: string
    component?: unknown
  }): () => void
  registerContextMenu(
    targetType: string,
    items: Array<{
      id: string
      label: string
      order?: number
      keybinding?: string
      /** The frame command whose chord the row shows. */
      command?: string
      when?(subject: unknown): boolean
      run(subject: unknown): void | Promise<void>
    }>,
  ): () => void
  provide<T>(key: ServiceKeyLike<T>, impl: T): () => void
  use<T>(key: ServiceKeyLike<T>): T
}

/**
 * Options of `createTerminalModule`: service keys, the host frame, the panel component and storage.
 *
 * @experimental
 */
export interface TerminalModuleOptions {
  keys: TerminalServiceKeys
  host: TerminalFrameHost
  /** The panel body component, supplied by the host. */
  panel: unknown
  /** The settings section body component, supplied by the host. */
  settingsPanel?: unknown
  /** Per-device storage for settings and the layout. */
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  /** Folders, worktrees and vaults to offer "Open in Terminal" on. */
  openIn?: readonly OpenInTerminalTarget[]
  /** Called for each new terminal or split; a non-empty result is its `cwd`, undefined leaves the host default. */
  defaultCwd?(): string | undefined
}

/**
 * The manifest `createTerminalModule` returns, structurally the host frame's module manifest.
 *
 * @experimental
 */
export interface TerminalModuleManifest {
  id: string
  title: string
  description: string
  icon: string
  inject: readonly ServiceKeyLike<unknown>[]
  /**
   * A shell is the host's, so the viewer needs the frame's `terminal` permission; without it the
   * frame shows no panel, commands or settings. The frame stamps it onto the commands, settings and menu rows `setup` registers.
   */
  requiresPermissions: readonly TerminalPermission[]
  setup(ctx: TerminalModuleContext): void
}

/**
 * Build the terminal module for a host frame: panel, commands, settings and the `TerminalService`.
 *
 * @experimental
 */
export function createTerminalModule(options: TerminalModuleOptions): TerminalModuleManifest {
  const { keys, host } = options
  return {
    id: TERMINAL_MODULE_ID,
    title: 'Terminal',
    description: 'An integrated terminal in the bottom panel, with tabs, splits and reattach.',
    icon: 'i-lucide-terminal',
    inject: [keys.transport],
    requiresPermissions: REQUIRES,
    setup(ctx) {
      const transport = ctx.use(keys.transport)
      const store = createSettingsStore(options.storage)
      // A change made here is announced; one announced elsewhere is read back
      // from the storage that window wrote to.
      const settings: SettingsStore = {
        ...store,
        set(patch) {
          store.set(patch)
          host.shared?.publish(TERMINAL_SETTINGS_TOPIC)
        },
      }
      const shared = host.shared
      if (shared) ctx.effect(() => shared.subscribe(TERMINAL_SETTINGS_TOPIC, () => store.reload()))
      const controller = createTerminalController({
        transport,
        settings,
        ...(options.storage ? { storage: options.storage } : {}),
        windowKey: host.windowKey(),
        reveal: () => showPanel(),
        detached: host.detach?.window() !== undefined,
        isTabHidden: (tabId) => host.detach?.hidden().includes(tabInstanceKey(tabId)) ?? false,
      })

      function showPanel(): void {
        const region = host.panelRegion()
        if (!region) return
        region.select(TERMINAL_PANEL_ID)
        if (!region.visible) region.toggle()
      }

      /** What `onWindowClose` decided for the close in progress. */
      let decidedClose: DetachedClose | undefined

      ctx.registerContextKey(TERMINAL_DETACHED_KEY, host.detach?.window() !== undefined)
      const focusKey = ctx.registerContextKey(TERMINAL_FOCUS_KEY, false)
      const appChordsKey = ctx.registerContextKey(APP_CHORDS_FOCUS_KEY, false)
      ctx.effect(() =>
        controller.onFocusChange((focused) => {
          focusKey.set(focused)
          appChordsKey.set(focused)
        }),
      )

      ctx.provide(keys.service, controller.service)
      const startIn = (): OpenTerminalOptions => {
        const cwd = options.defaultCwd?.()
        return cwd ? { cwd } : {}
      }
      // A split starts where its source pane is now (the cwd the shell reported),
      // else where a new terminal would.
      const splitIn = (): OpenTerminalOptions => {
        const id = activeLeaf(controller.layout())?.sessionId
        const cwd = id ? controller.meta(id)?.cwd : undefined
        return cwd ? { cwd } : startIn()
      }
      const strip = tabStrip(controller, host)
      const openContextMenu = host.openContextMenu
      setTerminalRuntime({
        controller,
        startIn,
        splitIn,
        keyHandler: keyHandlerFor(controller, host),
        detach: tabDetach(controller, host),
        moveTab: strip.move,
        ...(openContextMenu
          ? {
              openTabMenu: (tabId: string, x: number, y: number) =>
                openContextMenu(TERMINAL_TAB_TARGET, { tabId }, x, y),
            }
          : {}),
      })
      ctx.effect(() => () => {
        setTerminalRuntime(undefined)
        controller.dispose()
      })

      ctx.registerPanel({
        id: TERMINAL_PANEL_ID,
        title: 'Terminal',
        icon: 'i-lucide-terminal',
        location: 'bottom',
        component: options.panel,
        order: 0,
        // Detach: the panel moves with its layout, or one tab does. The shells stay
        // in the host; the new window attaches to the same ids.
        detachable: true,
        serialize: (key) => controller.serializeInstance(key),
        restore: (params, key) => controller.adopt(params, key),
        // The setting is read once, here. The frame runs `onWindowDiscard` in the
        // same step as the `close` this returns, so the discard applies the
        // outcome decided here even if the setting changes in between.
        onWindowClose: () => {
          decidedClose = controller.settings.get().detachedClose
          return framePolicy(decidedClose)
        },
        onWindowDiscard: (key, params) => {
          const setting = decidedClose ?? controller.settings.get().detachedClose
          decidedClose = undefined
          void controller.discard(key, params, setting)
        },
        ready: () => controller.whenLayoutAttached(),
      })
      if (options.settingsPanel) {
        ctx.registerSettings({
          id: 'terminal',
          title: 'Terminal',
          description: 'Font, cursor, scrollback, renderer, profile and keyboard routing.',
          icon: 'i-lucide-terminal',
          component: options.settingsPanel,
        })
      }

      const tabSource = host.tabSource
      if (tabSource) ctx.effect(() => tabSource(terminalTabSource(controller, strip)))
      ctx.registerContextMenu(TERMINAL_TAB_TARGET, tabMenuItems(controller, strip))

      for (const command of terminalCommands(
        controller,
        host,
        strip,
        showPanel,
        startIn,
        splitIn,
      )) {
        ctx.registerCommand(command)
      }

      for (const target of options.openIn ?? []) {
        ctx.registerContextMenu(target.targetType, [
          {
            id: 'terminal.openHere',
            label: 'Open in Terminal',
            order: 90,
            when: (subject) => Boolean(target.cwd(subject)),
            run: (subject) => {
              const cwd = target.cwd(subject)
              if (cwd) void controller.service.open({ cwd }).catch(warnOpenFailed)
            },
          },
        ])
      }

      // A detached window is handed its layout by the frame (`restore`), not by storage.
      // Reattach what the host still runs from before a reload. A failure here
      // leaves an empty panel, never a failed module.
      void controller.restore().catch((error: unknown) => {
        // oxlint-disable-next-line no-console
        console.warn('[terminal] could not restore the previous sessions', error)
      })
    },
  }
}

/** The xterm key handler for this module: the skip-shell policy against this window's commands. */
function keyHandlerFor(controller: TerminalController, host: TerminalFrameHost) {
  return createKeyHandler<HostCommand>({
    // The key handler only runs for a focused terminal.
    pick: (event) => host.pickCommand(event, { terminalFocus: true, inputFocus: true }),
    config: () => controller.settings.get(),
    run: (command) => void command.run('keybinding'),
    mac: () => host.mac(),
    hasSelection: () => controller.activeView()?.term.hasSelection() ?? false,
    perform: (action) => perform(controller, action),
  })
}

/**
 * Per-tab detach for the panel component and the `terminal.detachTab` command,
 * over the frame's seam; inert without one. The same checks serve both.
 *
 * Detaching the last tab still drawn here would leave an empty panel, so that
 * one detaches the whole panel instead (the window shows every tab, and the
 * panel is hidden here, as with the frame's whole-panel `view.detach`).
 */
export function tabDetach(
  controller: TerminalController,
  host: TerminalFrameHost,
): TerminalRuntime['detach'] {
  const frame = host.detach
  /** The instance to move for `tabId`, or undefined when nothing can. */
  const instanceFor = (tabId: string): string | undefined => {
    if (!frame || frame.window() !== undefined) return undefined
    const hidden = frame.hidden()
    const tabs = controller.layout().tabs
    if (!tabs.some((t) => t.id === tabId)) return undefined
    const shown = tabs.filter((t) => !hidden.includes(tabInstanceKey(t.id)))
    const key = shown.length > 1 ? tabInstanceKey(tabId) : PANEL_INSTANCE
    return frame.canDetach(key) ? key : undefined
  }
  return {
    canDetachTab: (tabId) => instanceFor(tabId) !== undefined,
    detachTab: (tabId) => {
      const key = instanceFor(tabId)
      if (key !== undefined) void frame?.detach(key)
    },
    isTabHidden: (tabId) => frame?.hidden().includes(tabInstanceKey(tabId)) ?? false,
  }
}

export type TabStrip = ReturnType<typeof tabStrip>

/**
 * The tabs drawn in this window, in order. A tab in its own window is not drawn,
 * so every index the strip, the menu and the frame use is into this list.
 */
export function tabStrip(controller: TerminalController, host: TerminalFrameHost) {
  const detach = tabDetach(controller, host)
  const shown = () => controller.layout().tabs.filter((t) => !detach.isTabHidden(t.id))
  const move = controller.moveTab
  const stepFor = (tabId: string, step: -1 | 1) => {
    const list = shown()
    const from = list.findIndex((t) => t.id === tabId)
    const to = moveTarget(from, step, list.length)
    return to === null ? null : { from, to }
  }
  return { shown, move, stepFor }
}

/**
 * The tabs drawn in this window as a frame tab source. Activating one focuses
 * its active terminal, so focus stays in the panel for the next step. Close
 * kills the tab's sessions, as the panel's close does; reopen starts a new
 * shell where the closed tab was.
 */
export function terminalTabSource(
  controller: TerminalController,
  strip: TabStrip,
): TerminalTabSource {
  const { shown, move } = strip
  return {
    id: TERMINAL_MODULE_ID,
    count: () => shown().length,
    activeIndex: () => shown().findIndex((t) => t.id === controller.layout().activeTab),
    activate(index) {
      const tab = shown()[index]
      if (!tab) return
      controller.activateTab(tab.id)
      controller.service.focus()
    },
    async close(index) {
      const tab = shown()[index]
      if (!tab) return
      await controller.closeTab(tab.id)
      // Keep focus in the panel, on the tab that took over.
      if (shown().length > 0) controller.service.focus()
    },
    move,
    reopen: () => controller.reopenClosed(),
    canReopen: () => controller.canReopen(),
    subscribe: (listener) => controller.subscribe(listener),
  }
}

/**
 * The tab context menu, matching the notes strip's: close, close others and the
 * move rows. The move rows show the frame's move chords, which act on the active
 * tab; the rows move the tab that was right-clicked.
 */
function tabMenuItems(controller: TerminalController, strip: TabStrip) {
  const tabOf = (subject: unknown) => (subject as { tabId: string }).tabId
  const moveBy = (step: -1 | 1) => (subject: unknown) => {
    const at = strip.stepFor(tabOf(subject), step)
    if (at) strip.move(at.from, at.to)
  }
  return [
    {
      id: 'terminalTab.close',
      label: 'Close',
      order: 10,
      run: (subject: unknown) => controller.closeTab(tabOf(subject)),
    },
    {
      id: 'terminalTab.closeOthers',
      label: 'Close others',
      order: 20,
      when: () => strip.shown().length > 1,
      run: async (subject: unknown) => {
        const keep = tabOf(subject)
        const others = strip.shown().filter((t) => t.id !== keep)
        controller.activateTab(keep)
        await Promise.all(others.map((t) => controller.closeTab(t.id)))
      },
    },
    {
      id: 'terminalTab.moveLeft',
      label: 'Move left',
      keybinding: 'mod+shift+left',
      command: 'shell.moveTabLeft',
      order: 30,
      when: (subject: unknown) => strip.stepFor(tabOf(subject), -1) !== null,
      run: moveBy(-1),
    },
    {
      id: 'terminalTab.moveRight',
      label: 'Move right',
      keybinding: 'mod+shift+right',
      command: 'shell.moveTabRight',
      order: 40,
      when: (subject: unknown) => strip.stepFor(tabOf(subject), 1) !== null,
      run: moveBy(1),
    },
  ]
}

function warnOpenFailed(error: unknown): void {
  // oxlint-disable-next-line no-console
  console.warn('[terminal] could not open a terminal', error)
}

/**
 * Carry out a platform chord on the focused terminal. `navigator.clipboard` is
 * missing outside a secure context and rejects when permission is denied; either
 * leaves the clipboard chord a no-op, logged, never an unhandled rejection.
 */
export function perform(controller: TerminalController, action: PlatformChordAction): void {
  const view = controller.activeView()
  if (!view) return
  const clipboardFailed = (error: unknown) => {
    // oxlint-disable-next-line no-console
    console.warn('[terminal] the clipboard is not available', error)
  }
  if (action.kind === 'send') view.term.input(action.data, true)
  else if (action.kind === 'copy') {
    const selection = view.term.getSelection()
    if (!selection) return
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(selection))
      .catch(clipboardFailed)
  } else if (action.kind === 'paste') {
    void Promise.resolve()
      .then(() => navigator.clipboard.readText())
      .then((text) => view.term.paste(text))
      .catch(clipboardFailed)
  }
  // 'swallow': the chord is consumed and nothing else happens.
}

function terminalCommands(
  controller: TerminalController,
  host: TerminalFrameHost,
  strip: TabStrip,
  showPanel: () => void,
  startIn: () => OpenTerminalOptions,
  splitIn: () => OpenTerminalOptions,
) {
  const inTerminal = 'terminalFocus'
  const detach = tabDetach(controller, host)
  const focusActive = () => controller.activeView()?.focus()
  // Off macOS `mod` is ctrl, whose chords are the shell's readline keys, so some
  // defaults differ there. See the README's platform table.
  return [
    {
      id: 'terminal.toggle',
      title: 'Terminal: Toggle Terminal',
      keybinding: 'ctrl+`',
      run: async () => {
        const region = host.panelRegion()
        if (!region) return
        // Tabs in their own windows are not drawn here: a panel holding only
        // those shows "No terminals." and counts as empty.
        const shown = strip.shown().length
        // A panel that is already showing but empty (the frame opens its panel
        // region by default) gets its first terminal rather than being hidden.
        if (region.visible && region.activeId === TERMINAL_PANEL_ID && shown > 0) {
          region.toggle()
          return
        }
        if (shown === 0) await controller.open(startIn())
        else {
          showPanel()
          // The region shows on Vue's next flush; until then the terminal sits in
          // an inert or hidden subtree and the browser ignores a focus.
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        focusActive()
      },
    },
    {
      id: 'terminal.new',
      title: 'Terminal: New Terminal',
      run: async () => void (await controller.open(startIn())),
    },
    {
      id: 'terminal.split',
      title: 'Terminal: Split Terminal Right',
      // cmd+d on macOS, as in iTerm2, Ghostty and Warp, and cmd+\ as in VS Code.
      // Shift turns `5` into `%` in `KeyboardEvent.key`, which is what a chord matches.
      keybinding: { mac: ['mod+d', 'mod+\\'], default: 'ctrl+shift+%' },
      when: inTerminal,
      run: async () => void (await controller.split('right', splitIn())),
    },
    {
      id: 'terminal.splitDown',
      title: 'Terminal: Split Terminal Down',
      // cmd+shift+d on macOS, as in iTerm2, Ghostty and Warp, and cmd+shift+\ as in
      // VS Code. Off macOS it has no chord, like VS Code: ctrl+shift+d is still
      // ctrl+d (EOF) to the shell.
      keybinding: { mac: ['mod+shift+d', 'mod+shift+|'] },
      when: inTerminal,
      run: async () => void (await controller.split('down', splitIn())),
    },
    {
      id: 'terminal.detachTab',
      title: 'Terminal: Move Tab to New Window',
      // Not offered in a detached window; `detachTab` also checks, as the button does.
      when: `${inTerminal} && !${TERMINAL_DETACHED_KEY}`,
      run: () => {
        const tab = controller.layout().activeTab
        if (tab) detach.detachTab(tab)
      },
    },
    {
      id: 'terminal.kill',
      title: 'Terminal: Kill Terminal',
      when: inTerminal,
      run: () => controller.kill(),
    },
    {
      id: 'terminal.focusNext',
      title: 'Terminal: Focus Next Terminal',
      when: inTerminal,
      run: () => controller.focusStep(1, detach.isTabHidden),
    },
    {
      id: 'terminal.focusPrev',
      title: 'Terminal: Focus Previous Terminal',
      when: inTerminal,
      run: () => controller.focusStep(-1, detach.isTabHidden),
    },
    {
      id: 'terminal.find',
      title: 'Terminal: Find',
      keybinding: 'mod+f',
      when: inTerminal,
      run: () => controller.setUi({ find: true }),
    },
    {
      id: 'terminal.clear',
      title: 'Terminal: Clear',
      // macOS only: elsewhere ctrl+k belongs to the shell (kill-line).
      keybinding: { mac: 'mod+k' },
      // Names `inputFocus` so the window dispatcher runs it from xterm's textarea,
      // and beats `shell.commandPalette` on the shared chord.
      when: 'terminalFocus && inputFocus',
      run: () => controller.activeView()?.term.clear(),
    },
    {
      id: 'terminal.selectAll',
      title: 'Terminal: Select All',
      when: inTerminal,
      run: () => controller.activeView()?.term.selectAll(),
    },
    {
      id: 'terminal.showPerformance',
      title: 'Terminal: Show Performance',
      run: () => controller.setUi({ hud: !controller.ui().hud }),
    },
  ]
}
