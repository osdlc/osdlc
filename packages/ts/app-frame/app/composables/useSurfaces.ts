/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Detached surfaces — a route whose CONTAINER is chosen at routing time.
 *
 * # The distinction this file exists to hold
 *
 * Settings is **addressed** as a route and **presented** as a container. Those
 * are two different decisions.
 *
 *   - Addressing is unchanged. `/settings` is a real route with a real page,
 *     `?section=` still deep-links it, and every existing link — the experience
 *     rail's Settings tab, the ◫ flyout's "All appearance settings…", the
 *     palette's "Settings: Open settings", a bookmark — is still a link to
 *     `/settings`.
 *     Nothing moved to an overlay query param, and nothing has to know what
 *     kind of container it will end up in.
 *   - Presentation is decided HERE, once, from the runtime and the window's own
 *     identity: a separate OS window on the desktop, a modal in a browser.
 *
 * That is why the decision lives in a registry-driven global middleware
 * (`middleware/surface-presentation.global.ts`) rather than in a component.
 * A component-side decision would have to be repeated at every entry point and
 * would silently miss the ones it did not know about — a deep link, a
 * `router.push` inside an experience, the native menu. A middleware sees every
 * navigation there is, and this one NAMES NO ROUTE: it looks the target path up
 * in the registry below, exactly as `window-scope.global.ts` looks the target
 * path up in the module registry.
 *
 * # The four presentations, and why there are four rather than two
 *
 * {@link resolveSurfacePresentation} is pure and total:
 *
 *   - `page` — this window IS the surface (`?win=surface&item=<id>`). The
 *     route renders in place. **This is the loop guard**: the settings window's
 *     own webview loads `/settings`, and without an identity flag saying "I am
 *     already the settings window" the middleware would intercept inside it and
 *     open another window, forever. The flag is in the window's own URL, the
 *     same device focused windows use and for the same three reasons: a browser
 *     can render it, it survives a reload, and the Tauri label is DERIVED from
 *     it rather than being a second source of truth.
 *   - `window` — a desktop runtime that is not already the surface's window.
 *     Open (or raise) a real `WebviewWindow`. Decorated: the OS owns window
 *     chrome, and undecorating means re-implementing traffic lights, drag and
 *     resize.
 *   - `overlay` — a browser, navigating from a route that is already on screen.
 *     The navigation is CANCELLED and the surface is presented over the route
 *     you were on, which therefore stays mounted. "Do not leave the page",
 *     mechanically.
 *   - `standalone` — a browser, cold. There is no route to stay on, so the
 *     navigation is allowed through and the modal opens over the bare shell.
 *     Returning `false` from middleware during the initial hydration shows
 *     Nuxt's 404 page rather than cancelling, so cancelling here is not merely
 *     wrong, it is impossible.
 *
 * The asymmetry between the last two is the whole cold-load answer: **the modal
 * never destroys what is behind it.** Warm, there is something behind, so it is
 * kept. Cold, there is nothing behind but the shell's own chrome, so that is
 * what shows — and the address bar still reads `/settings?section=…`, so a
 * shared link keeps meaning what it said.
 */
import { computed, markRaw, reactive, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { parseViewItem, viewRoutePath } from '../utils/detachedView'
import { samePath } from '../utils/routes'
import { publishShell, subscribeShell } from './useShellChannel'
import {
  openShellWindow,
  shellWindowId,
  shellWindowUrl,
  type OpenShellWindowResult,
  type ShellWindowContext,
} from './useShellWindow'

/**
 * A route that presents in its own container.
 *
 * Declared, never hardcoded: the frame registers its own Settings from
 * `plugins/surfaces.client.ts` through this same public call, so a host or an
 * experience that wants its own detached surface is not a special case being
 * tolerated beside the real one — it is the same kind of thing.
 *
 * @experimental
 */
export interface SurfaceDecl {
  /** Stable id. Also the `item` half of the window's identity and its label. */
  id: string
  /** The route this surface is addressed by. */
  path: string
  /** Human title — the OS window's title and the modal's accessible name. */
  title: string
  /** The component both containers render. ONE implementation, two mounts. */
  component?: unknown
  /** OS-window geometry. Ignored by the modal, which sizes itself. */
  width?: number
  height?: number
}

interface SurfaceState {
  surfaces: SurfaceDecl[]
}

// SPA-only singleton (`ssr: false` everywhere), mirroring useSettings.ts.
const state = reactive<SurfaceState>({ surfaces: [] })

/**
 * Register one detached surface. Dedupes by `id`; returns its disposer, the
 * same shape `registerSettings` / `registerCapability` / `registerWindowCommand`
 * return, and removing BY IDENTITY for the same reason.
 *
 * `component` is `markRaw`'d: it is an opaque foreign object that must not be
 * deep-wrapped when pushed into a reactive registry.
 *
 * @experimental
 */
export function registerSurface(surface: SurfaceDecl): () => void {
  if (state.surfaces.some((entry) => entry.id === surface.id)) {
    console.warn(`[surfaces] duplicate surface id ignored: ${surface.id}`)
    return () => {}
  }
  state.surfaces.push({
    ...surface,
    component: surface.component ? markRaw(surface.component as object) : surface.component,
  })
  const registered = state.surfaces[state.surfaces.length - 1]!
  return () => {
    const index = state.surfaces.indexOf(registered)
    if (index !== -1) state.surfaces.splice(index, 1)
  }
}

/**
 * Every registered surface, as data.
 *
 * @experimental
 */
export function useSurfaces(): ComputedRef<readonly SurfaceDecl[]> {
  return computed(() => state.surfaces)
}

/**
 * The surface with this id, or undefined.
 *
 * @experimental
 */
export function findSurface(id: string | undefined): SurfaceDecl | undefined {
  if (!id) return undefined
  return state.surfaces.find((surface) => surface.id === id)
}

/**
 * The surface a route path addresses, or undefined.
 *
 * Compared with `samePath`, not `===`: the built SPA serves `/settings/` where
 * every registration says `/settings`, and a bare equality here would leave the
 * whole mechanism inert in the shipped app while passing in dev.
 *
 * @experimental
 */
export function findSurfaceForPath(path: string | undefined): SurfaceDecl | undefined {
  if (!path) return undefined
  return state.surfaces.find((surface) => samePath(surface.path, path))
}

/**
 * Empty the registry. Test-only.
 *
 * @experimental
 */
export function resetSurfaces(): void {
  state.surfaces.splice(0, state.surfaces.length)
  dismissSurfaceOverlay()
}

// ── The presentation decision ───────────────────────────────────────────────

/**
 * Which container a surface is presented in. See the header for each.
 *
 * @experimental
 */
export type SurfacePresentation = 'page' | 'window' | 'overlay' | 'standalone'

/**
 * What {@link resolveSurfacePresentation} decides from.
 *
 * @experimental
 */
export interface SurfacePresentationInput {
  /** The surface being addressed. */
  surface: SurfaceDecl
  /** The identity of the window doing the addressing. */
  window: ShellWindowContext
  /** True in a runtime that can open real OS windows. */
  desktop: boolean
  /**
   * True when there is already a route on screen to present over — false on a
   * cold load, where `from` is vue-router's START_LOCATION and matches nothing.
   */
  resident: boolean
}

/**
 * Pure, total, and the only place the rule is written down.
 *
 * Pure on purpose: the desktop half of this is not drivable by Playwright, so
 * the RULE is unit-tested for all four outcomes and only the browser half is
 * driven end to end. A decision buried in a component would leave the desktop
 * branch asserted by nobody.
 *
 * @experimental
 */
export function resolveSurfacePresentation(input: SurfacePresentationInput): SurfacePresentation {
  const own = input.window.mode === 'surface' && input.window.item === input.surface.id
  if (own) return 'page'
  if (input.desktop) return 'window'
  return input.resident ? 'overlay' : 'standalone'
}

/**
 * The surface a window IS, or undefined.
 *
 * Also the redirect rule for a surface window: a settings window that is asked
 * for any other route is still a settings window, so it goes back to its own —
 * the same "this window is one thing, and a stale link lands back on it"
 * closure `window-scope.global.ts` applies to a focused window. On the desktop
 * a different surface is the exception: it opens in its own OS window.
 *
 * @experimental
 */
export function ownSurface(context: ShellWindowContext): SurfaceDecl | undefined {
  if (context.mode !== 'surface') return undefined
  return findSurface(context.item) ?? detachedViewSurface(context.item)
}

/**
 * The surface a detached view's window IS (`view.<contribution>.<instanceKey>`).
 * Derived from the item rather than registered: a view surface exists
 * only while its window does, and the window's identity already says everything
 * the surface needs (the route is a function of the contribution id).
 */
function detachedViewSurface(item: string | undefined): SurfaceDecl | undefined {
  const view = parseViewItem(item)
  if (!view) return undefined
  return { id: item!, path: viewRoutePath(view.contribution), title: view.contribution }
}

// ── The OS-window container ─────────────────────────────────────────────────

/**
 * The channel topic that hands an already-open surface window the query a
 * re-request carried: `{ id: <window id>, query }`.
 *
 * @experimental
 */
export const SURFACE_QUERY_TOPIC = 'shell.surfaceQuery'

/**
 * Open (or raise) the OS window for a surface.
 *
 * Idempotent by construction: the window id is DERIVED from the surface id, so
 * a second `/settings` navigation finds the window that is already open and
 * focuses it rather than stacking a duplicate.
 *
 * The window boots at `/` carrying its identity and walks to the surface's own
 * route client-side — see `shellWindowUrl` for why a deep boot path is the one
 * thing that cannot be relied on over Tauri's asset protocol.
 *
 * A raise loads no URL, so the query (`?section=`) would never reach a window
 * that is already open. It goes over the channel instead, and the window moves
 * to it ({@link followSurfaceQuery}) — the same re-request the browser overlay
 * honours. An empty query is sent too: the overlay applies it, putting the pane
 * back on the first section, and every call here is a navigation, not a bare
 * raise (`useDetachedViews` raises through `openShellWindow` directly).
 *
 * One gap remains: a window whose label exists but whose app has not booted
 * yet (a second request racing the first one's window creation) has no
 * subscriber, so the message is lost and the window lands on the query of the
 * request that created it.
 *
 * @experimental
 */
export async function openSurfaceWindow(
  surface: SurfaceDecl,
  query: Record<string, string> = {},
  productName?: string,
): Promise<OpenShellWindowResult> {
  const id = shellWindowId('surface', surface.id)
  const result = await openShellWindow({
    id,
    url: shellWindowUrl('surface', surface.id, '/', query),
    title: productName ? `${surface.title} — ${productName}` : surface.title,
    // Smaller than openShellWindow's 1100×780 default: a settings window is a
    // two-column form, not a shell.
    width: surface.width ?? 860,
    height: surface.height ?? 640,
  })
  if (result === 'focused') {
    publishShell(SURFACE_QUERY_TOPIC, { id, query })
  }
  return result
}

/**
 * In a surface window, follow the query another window's re-request sent
 * ({@link openSurfaceWindow}): `navigate` is handed the surface's own route and
 * that query. A message naming another window, or a window that is no surface,
 * is ignored. `context` is read per message, so a ref follows a replaced
 * identity. Returns the disposer.
 *
 * @experimental
 */
export function followSurfaceQuery(
  context: MaybeRefOrGetter<ShellWindowContext>,
  navigate: (to: { path: string; query: Record<string, string> }) => void,
): () => void {
  return subscribeShell(SURFACE_QUERY_TOPIC, (value) => {
    const message = value as { id?: unknown; query?: unknown } | null
    const self = toValue(context)
    if (!message || message.id !== self.id) return
    if (typeof message.query !== 'object' || message.query === null) return
    const own = ownSurface(self)
    if (!own) return
    navigate({ path: own.path, query: message.query as Record<string, string> })
  })
}

// ── The modal container ─────────────────────────────────────────────────────

interface SurfaceOverlayState {
  /** The surface on screen, or null when nothing is overlaid. */
  surface: SurfaceDecl | null
  /**
   * The requested query, which is where `?section=` arrives. The modal owns it
   * from here rather than writing it back to the address bar: an overlay is not
   * in the address bar at all, so its internal state cannot be either.
   */
  query: Record<string, string>
  /**
   * True when the modal is standing on the surface's OWN route because there
   * was nothing to present over. Closing then has somewhere to go, and that is
   * the only thing this flag is for.
   */
  standalone: boolean
}

const overlay = reactive<SurfaceOverlayState>({
  surface: null,
  query: {},
  standalone: false,
})

/**
 * Held OUTSIDE the reactive state on purpose: an element in a `reactive` gets a
 * proxy, and calling `.focus()` on a proxied DOM node is a class of bug worth
 * never having. Nothing renders from it, so it needs no reactivity.
 */
let invoker: HTMLElement | null = null

/**
 * The modal's state. Read by `ShellSurfaceModal`.
 *
 * @experimental
 */
export function useSurfaceOverlay() {
  return overlay
}

/**
 * Present a surface in the modal.
 *
 * The invoker is captured here rather than in the modal, because by the time
 * the modal mounts, focus has already moved: the middleware runs while the
 * clicked link is still the active element, which is exactly what makes
 * "focus returns to the invoker on close" possible without every call site
 * passing one in.
 *
 * @experimental
 */
export function openSurfaceOverlay(
  surface: SurfaceDecl,
  query: Record<string, string> = {},
  options: { standalone?: boolean } = {},
): void {
  if (typeof document !== 'undefined') {
    const active = document.activeElement
    invoker = active instanceof HTMLElement && active !== document.body ? active : null
  }
  overlay.surface = surface
  overlay.query = { ...query }
  overlay.standalone = options.standalone ?? false
}

/**
 * Take the modal down without touching focus. What a NAVIGATION does: leaving
 * the route the modal was presented over dismisses it, and the thing that
 * opened it is not where focus should land afterwards.
 *
 * @experimental
 */
export function dismissSurfaceOverlay(): void {
  overlay.surface = null
  overlay.query = {}
  overlay.standalone = false
  invoker = null
}

/**
 * Take the modal down and hand focus back to whatever opened it. What a USER
 * does — Escape, the backdrop, the close button.
 *
 * The restore is deferred by a macrotask on purpose. Clearing the state above
 * unmounts the dialog on Vue's next DOM patch, and a browser that loses its
 * focused element to an unmount moves focus to `<body>` — which would land
 * AFTER a synchronous `.focus()` here and quietly undo it. A timeout runs after
 * the patch, so the invoker wins.
 *
 * @experimental
 */
export function closeSurfaceOverlay(): void {
  const target = invoker
  dismissSurfaceOverlay()
  if (target === null) return
  setTimeout(() => {
    if (target.isConnected) target.focus()
  }, 0)
}
