/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Window identity, and the command registry that is scoped to it.
 *
 * The in-window focus mode can be promoted to a real OS window, which makes one
 * question load-bearing: **which window is this, and what exists in it?**
 *
 * # The mode is in the URL, and that is deliberate
 *
 * A window's identity is read from its own query string — `?win=focused&item=<id>`
 * — not from a Tauri window label, not from an IPC call, not from anything that
 * needs a desktop runtime. Three consequences, all of them wanted:
 *
 *   1. The web build renders a focused window. `isDesktopRuntime()` is false
 *      there and the transport falls back to HTTP, but the *chrome* is identical,
 *      so window-mode layout, registry scoping and palette isolation are all
 *      testable headlessly in a browser (see
 *      .
 *   2. A focused window survives a reload — its identity is in the address,
 *      not in memory. The global middleware (`window-scope`, `surface-presentation`)
 *      stamps it back onto every in-window navigation.
 *   3. Nothing in this module imports `@tauri-apps/*` at module scope, so it
 *      loads in a plain browser exactly as it does in the app.
 *
 * The Tauri window LABEL is derived from the same pair rather than being a
 * second source of truth ({@link shellWindowId}), and it is used for one thing:
 * finding an already-open window so a second "open" focuses it instead of
 * stacking a duplicate.
 *
 * # Why a keyed registry rather than relying on the realm
 *
 * Each Tauri window is its own webview, so each already gets its own JS realm
 * and therefore its own copy of `useContributions()`'s module singleton. Relying
 * on that would make palette isolation an accident of the runtime: it holds
 * nowhere else, and it is untestable without two OS windows.
 *
 * So window scoping is expressed explicitly, keyed by window id:
 *
 *   - a **global** command declares which window modes it exists in
 *     (`CommandContribution.windows`; absent = every mode);
 *   - a **window-local** command is registered against a window id
 *     ({@link registerWindowCommand}) and resolves in that window ALONE.
 *
 * `useWindowCommands()` is what every dispatch surface reads.
 * `usePlatform().commands` remains the registration surface; this is a
 * resolution layer over it.
 *
 * Two window contexts can therefore be resolved in ONE realm — which is what a
 * unit test does, and what the host's `/scope-lab` page demonstrates through
 * the public API.
 */
import { computed, onBeforeUnmount, onMounted, reactive, type ComputedRef } from 'vue'
// Statically imported, and safe: `useContributions.ts` only ever imports the
// `ShellWindowMode` TYPE back from here, which is erased — so this edge is
// one-directional at runtime and closes no cycle.
import {
  modulePermitted,
  moduleVisibleInWindow,
  permitted,
  useContributions,
  useNav,
  useOwnedNav,
  type CommandContribution,
  type WindowCommand,
} from './useContributions'
import { isChords, keybindingEnv, resolveChords, type KeybindingEnv } from '../utils/keybinding'
import { useKeybindingOverrides, type KeybindingOverrides } from './useKeybindingOverrides'
import { isDesktopRuntime } from '../utils/runtime'
import { withQuery } from '../utils/withQuery'
import { parseWhen } from '../utils/when'

/**
 * What a window IS.
 *
 * - `workbench` — the full shell: every scope item on offer, cross-scope
 *   surfaces available.
 * - `focused` — the window IS one scope item. Cross-scope affordances are not
 *   hidden here, they are absent: the host does not mount them and this
 *   module's resolution does not return their commands.
 * - `surface` — the window IS one detached surface (see `useSurfaces.ts`).
 *   Settings is the frame's own: on the desktop `/settings` opens a separate,
 *   OS-decorated window instead of moving the workbench, and that window has
 *   no stage, no panes and none of the workbench's verbs. `item` carries the
 *   surface's id, exactly as it carries the scope item's for `focused`.
 *
 * @experimental
 */
export type ShellWindowMode = 'workbench' | 'focused' | 'surface'

/**
 * What a window is: its id, its mode, and the one thing it shows when it is not
 * the workbench. {@link useShellWindow} holds the current one.
 *
 * @experimental
 */
export interface ShellWindowContext {
  /** Stable per-window id. Also the Tauri window label. */
  id: string
  mode: ShellWindowMode
  /**
   * What this window IS — the scope item when `mode === 'focused'`, the
   * surface id when `mode === 'surface'`. One slot for both, because both
   * modes are the same statement: this window is exactly one thing.
   */
  item?: string
}

/**
 * Query keys carrying the window's identity. Public: a host builds URLs with them.
 *
 * @experimental
 */
export const SHELL_WINDOW_QUERY = {
  mode: 'win',
  item: 'item',
} as const

/**
 * The workbench window's id — Tauri's own default label for the first window.
 *
 * @experimental
 */
export const MAIN_SHELL_WINDOW_ID = 'main'

/**
 * A Tauri label admits `[a-zA-Z0-9-/:_]`. the host's item ids are UUIDs,
 * which are already in that set; a surface id is dotted (`shell.settings`) and
 * is not. Anything outside the set is folded to `_` rather than being passed
 * through to fail at window-creation time.
 */
const labelSafe = (item: string) => item.replace(/[^a-zA-Z0-9\-/:_]/g, '_')

/**
 * The window id (and Tauri label) for a mode/item pair.
 *
 * Derived rather than minted, so "open the window for X" is idempotent: the
 * second call finds the first window instead of stacking a duplicate. That is
 * what makes a settings window single-instance, and it is the SAME mechanism
 * that makes a focused window single-instance — one derivation, two modes.
 *
 * @experimental
 */
export function shellWindowId(mode: ShellWindowMode, item?: string): string {
  if (mode === 'workbench' || !item) return MAIN_SHELL_WINDOW_ID
  return `${mode === 'focused' ? 'focus' : 'surface'}-${labelSafe(item)}`
}

/**
 * The URL a window of this identity boots at.
 *
 * `path` is the route the window opens on — the root by default, because the
 * root is the one route guaranteed to resolve from a static bundle without an
 * SPA fallback (a built Nuxt SPA emits `index.html`; a deep path served over
 * Tauri's asset protocol would 404 before the router ever ran). A surface
 * window relies on exactly that: it boots at `/` carrying its identity, and the
 * global middleware walks it to the surface's own route CLIEN , where no
 * asset protocol is involved.
 *
 * `extra` rides along so a deep link's own query survives the trip into a new
 * window — `/settings?section=effects` opening a settings window must land on
 * Effects, not on whatever was open last.
 *
 * @experimental
 */
export function shellWindowUrl(
  mode: ShellWindowMode,
  item?: string,
  path = '/',
  extra?: Record<string, string>,
): string {
  const params: Record<string, string> = { ...extra }
  if (mode !== 'workbench' && item) {
    params[SHELL_WINDOW_QUERY.mode] = mode
    params[SHELL_WINDOW_QUERY.item] = item
  }
  return withQuery(path, params)
}

/**
 * Parse a window context out of a query string. Pure, so the whole resolution
 * is unit-testable without a document.
 *
 * Anything unrecognised resolves to the workbench, and a mode with no item does
 * too: a window that cannot say WHICH thing it is is not one of those windows,
 * and degrading to the full shell is strictly better than rendering a shell
 * with an empty identity.
 *
 * @experimental
 */
export function parseShellWindowContext(search: string): ShellWindowContext {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const mode = params.get(SHELL_WINDOW_QUERY.mode)
  const item = params.get(SHELL_WINDOW_QUERY.item) ?? undefined
  if ((mode !== 'focused' && mode !== 'surface') || !item) {
    return { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' }
  }
  return { id: shellWindowId(mode, item), mode, item }
}

/**
 * This window's identity.
 *
 * Resolved ONCE, lazily, from `location.search` — `useState`'s initializer runs
 * at most once per app instance, and a window's identity never changes while it
 * is open (a client-side navigation may drop the query before the global
 * middleware stamps it back, which must NOT turn a focused window back into a
 * workbench).
 *
 * @experimental
 */
export function useShellWindow() {
  return useState<ShellWindowContext>('shell.window', () =>
    typeof window === 'undefined'
      ? { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' }
      : parseShellWindowContext(window.location.search),
  )
}

/**
 * True in a window that IS one detached surface — the settings window.
 *
 * @experimental
 */
export function useIsSurfaceWindow(): ComputedRef<boolean> {
  const ctx = useShellWindow()
  return computed(() => ctx.value.mode === 'surface')
}

// ── The window-scoped command registry ──

/**
 * Window-local commands, keyed by window id. An SPA-only singleton, mirroring
 * `useContributions`'s own store — the point of the key is that two window
 * contexts resolved in ONE realm still cannot see each other's entries.
 */
const windowCommands = reactive<Record<string, CommandContribution[]>>({})

/**
 * Register a command that exists in ONE window.
 *
 * Returns its disposer, so a page (or a window that is closing) can take back
 * what it added — the same shape `registerCapability` and `registerPathSegments`
 * return, for the same reason.
 *
 * @experimental
 */
export function registerWindowCommand(windowId: string, command: CommandContribution): () => void {
  if (command.when !== undefined) parseWhen(command.when)
  // THE TRAP: `const list = (windowCommands[id] ??= [])`
  // binds the RAW array. `a[k] ??= v` desugars to `a[k] ?? (a[k] = v)`, and an
  // assignment expression evaluates to the assigned value — never to a re-read
  // of the key — so the reactive proxy is skipped and every later `push`/
  // `splice` on that handle mutates the array behind Vue's back. The first
  // registration still appeared (adding a key fires the object's own set trap),
  // which is exactly what makes it hard to see: it works once, then stops.
  // Assign, then READ BACK, so `list` is the proxy.
  windowCommands[windowId] ??= []
  const list = windowCommands[windowId]!
  if (list.some((c) => c.id === command.id)) {
    console.warn(
      `[frame] command ${command.id} is already registered in window ${windowId}; adding a second`,
    )
  }
  list.push(command)
  return () => {
    const at = list.indexOf(command)
    if (at !== -1) list.splice(at, 1)
  }
}

/**
 * Register commands for the calling component's lifetime, in this window: they
 * resolve from mount to unmount, so a shortcut that needs a component's own
 * state is a command (palette, chord hint, one dispatcher) and not a `window`
 * listener. Scope a chord to the component's state with `when` over context keys.
 *
 * @experimental
 */
export function useComponentCommands(commands: readonly CommandContribution[]): void {
  const windowId = useShellWindow().value.id
  let release: Array<() => void> = []
  onMounted(() => {
    release = commands.map((command) => registerWindowCommand(windowId, command))
  })
  onBeforeUnmount(() => {
    for (const off of release) off()
    release = []
  })
}

/**
 * Commands registered against one window id, as data.
 *
 * @experimental
 */
export function windowScopedCommands(windowId: string): readonly CommandContribution[] {
  return windowCommands[windowId] ?? []
}

/**
 * Does a globally-registered command exist in this window mode?
 *
 * Absence is "every mode", so an existing registration that says nothing keeps
 * behaving exactly as it did — the same defaults-by-absence rule the scope
 * claim, the sub-function strip and the pane indicators all follow.
 *
 * @experimental
 */
export function commandVisibleInWindow(
  command: CommandContribution,
  mode: ShellWindowMode,
): boolean {
  return command.windows === undefined || command.windows.includes(mode)
}

/**
 * A command with its chords resolved for `env`. `override` holds the chords
 * the person chose for it, which replace the declared ones in every runtime
 * and OS; an empty list leaves the command unbound.
 *
 * @experimental
 */
export function resolveCommandKeybinding(
  command: CommandContribution,
  env: KeybindingEnv,
  override?: readonly string[],
): WindowCommand {
  const binding = command.keybinding
  if (override === undefined && (binding === undefined || typeof binding === 'string')) {
    return command as WindowCommand
  }
  const { keybinding: _, ...rest } = command
  const declared = resolveChords(binding, env)
  const chords = override ?? declared
  return {
    ...rest,
    ...(chords.length > 0 ? { keybinding: chords[0] } : {}),
    ...(chords.length > 1 ? { keybindings: chords } : {}),
    ...(binding !== undefined && !isChords(binding) ? { keybindingMap: binding } : {}),
    ...(override !== undefined ? { defaultKeybindings: declared } : {}),
  }
}

/**
 * The commands one window offers: the globals its mode admits, then that
 * window's own, all filtered to what the viewer is permitted, each with its
 * chords resolved for `env` and replaced by the person's own where `overrides`
 * has them. Pure over its inputs, so the two-windows-in-one-realm case is a
 * unit test rather than a manual exercise.
 *
 * @experimental
 */
export function resolveWindowCommands(
  global: readonly CommandContribution[],
  ctx: ShellWindowContext,
  env: KeybindingEnv,
  overrides: KeybindingOverrides = {},
): WindowCommand[] {
  return [
    ...global.filter((command) => commandVisibleInWindow(command, ctx.mode)),
    ...windowScopedCommands(ctx.id),
  ]
    .filter((command) => permitted(command.requires))
    .map((command) =>
      resolveCommandKeybinding(
        command,
        env,
        Object.hasOwn(overrides, command.id) ? overrides[command.id] : undefined,
      ),
    )
}

/**
 * THE accessor every dispatch surface (palette, keybindings, menu bridge…)
 * reads. Reading `usePlatform().commands` directly is the bug this exists to
 * prevent: it would put a workbench-only verb on a focused window's ⌘K, and a
 * focused window's own verb on the workbench's. It is also the one place chords are
 * resolved for this runtime, OS and person, so every surface reads the same ones.
 *
 * @experimental
 */
export function useWindowCommands(): ComputedRef<WindowCommand[]> {
  const platform = useContributions()
  const ctx = useShellWindow()
  const { os } = useDsOs()
  const { overrides } = useKeybindingOverrides()
  return computed(() =>
    resolveWindowCommands(platform.commands, ctx.value, keybindingEnv(os.value), overrides.value),
  )
}

/**
 * Empty every window-local registry. Test-only.
 *
 * @experimental
 */
export function resetWindowCommands(): void {
  for (const id of Object.keys(windowCommands)) delete windowCommands[id]
}

// ── Nav, resolved for this window ──
//
// The same registration-surface / resolution-layer split the commands have:
// `useNav()` / `useOwnedNav()` keep meaning "everything registered", and these
// two are what a rendering call site reads. A window's mode is fixed for its
// lifetime, so reading it once outside the computed is not a reactivity bug —
// nothing can change it short of opening a different window.

/**
 * Nav rows that exist in THIS window. The sidebar's and the palette's source.
 *
 * @experimental
 */
export function useWindowNav() {
  return useNav(useShellWindow().value.mode)
}

/**
 * Owned nav rows that exist in THIS window. The experience strip's source.
 *
 * @experimental
 */
export function useWindowOwnedNav() {
  return useOwnedNav(useShellWindow().value.mode)
}

/**
 * The modules that exist in THIS window.
 *
 * The status bar's count reads this rather than `usePlatform().experiences`,
 * which is what is REGISTERED. In a focused window the two differ by exactly
 * the modules the window does not have, so a count of the registry would
 * disagree with the strip beside it.
 *
 * @experimental
 */
export function useWindowModules() {
  const platform = useContributions()
  const ctx = useShellWindow()
  return computed(() =>
    platform.experiences.filter(
      (module) => moduleVisibleInWindow(module, ctx.value.mode) && modulePermitted(module),
    ),
  )
}

// ── Opening a window ──

/**
 * What {@link openShellWindow} did.
 *
 * @experimental
 */
export type OpenShellWindowResult = 'created' | 'focused' | 'failed'

/**
 * What {@link openShellWindow} opens. The size applies only to a new window,
 * and is 1100 by 780 when left out.
 *
 * @experimental
 */
export interface OpenShellWindowOptions {
  /** Window id / Tauri label. Reused: opening the same id twice focuses it. */
  id: string
  /** Relative URL the window boots at — see {@link shellWindowUrl}. */
  url: string
  /** OS window title. This is what the dock, the taskbar and the Window menu show. */
  title: string
  width?: number
  height?: number
}

/** Handles of the browser windows this realm opened, so {@link closeShellWindow} can close one by id. */
const browserWindows = new Map<string, Window>()

/**
 * Close a window {@link openShellWindow} opened: the webview on desktop, the
 * `window.open` handle in a browser. A window that is already gone is not an error.
 *
 * @experimental
 */
export async function closeShellWindow(id: string): Promise<void> {
  if (typeof window === 'undefined') return
  if (isDesktopRuntime()) {
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
      await (await WebviewWindow.getByLabel(id))?.close()
    } catch (error) {
      console.error('[shell-window] close failed:', error)
    }
    return
  }
  browserWindows.get(id)?.close()
  browserWindows.delete(id)
}

/**
 * Whether a browser window {@link openShellWindow} opened has been closed. Undefined
 * for a window this page holds no handle to: on the desktop, or after a reload.
 *
 * @experimental
 */
export function browserWindowClosed(id: string): boolean | undefined {
  return browserWindows.get(id)?.closed
}

/**
 * Open (or raise) a window.
 *
 * Domain-free: it takes an id, a URL and a title. the host's binding is what
 * knows that the id encodes a vault and the title is the vault's label.
 *
 * Two backends, one contract:
 *
 *   - **Tauri** — a real `WebviewWindow`. An existing window with this label is
 *     raised rather than duplicated. A raise does not load `url`: a caller
 *     whose URL carries state for the window delivers it another way (see
 *     `openSurfaceWindow`).
 *   - **Browser** — a named `window.open`. A named popup is also raise-not-
 *     duplicate, which is what makes the affordance drivable in Playwright: the
 *     new page arrives on the context as a real second page running the same
 *     bundle, so palette isolation is asserted across two live windows.
 *
 * @experimental
 */
export async function openShellWindow(
  options: OpenShellWindowOptions,
): Promise<OpenShellWindowResult> {
  if (typeof window === 'undefined') return 'failed'
  const width = options.width ?? 1100
  const height = options.height ?? 780

  if (isDesktopRuntime()) {
    try {
      // Dynamic import so Tauri module internals never evaluate in a browser.
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
      const existing = await WebviewWindow.getByLabel(options.id)
      if (existing) {
        await existing.setFocus()
        return 'focused'
      }
      const created = new WebviewWindow(options.id, {
        url: options.url,
        title: options.title,
        width,
        height,
        minWidth: 720,
        minHeight: 480,
        resizable: true,
      })
      return await new Promise<OpenShellWindowResult>((resolve) => {
        created.once('tauri://created', () => resolve('created'))
        created.once('tauri://error', (event) => {
          console.error('[shell-window] window creation failed:', event)
          resolve('failed')
        })
      })
    } catch (error) {
      console.error('[shell-window] WebviewWindow unavailable:', error)
      return 'failed'
    }
  }

  const opened = window.open(options.url, options.id, `width=${width},height=${height}`)
  if (opened === null) return 'failed'
  browserWindows.set(options.id, opened)
  // A named window that already existed is re-used rather than re-created, and
  // the browser gives no flag for which happened. Reported as `created`: the
  // caller's contract is "a window with this identity is now on screen".
  opened.focus()
  return 'created'
}

/**
 * Set the OS window's title.
 *
 * This IS the dock/taskbar integration: on macOS the Window menu and the dock's
 * window list are populated from window titles, and on Windows/Linux so is the
 * taskbar entry. A focused window titled with its item's name is therefore
 * findable without the app being in front. Outside Tauri only `document.title`
 * is set, since that is the only title there is.
 *
 * @experimental
 */
export async function setShellWindowTitle(title: string): Promise<void> {
  if (typeof window === 'undefined') return
  if (typeof document !== 'undefined') document.title = title
  if (!isDesktopRuntime()) return
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().setTitle(title)
  } catch (error) {
    console.debug('[shell-window] setTitle unavailable:', error)
  }
}
