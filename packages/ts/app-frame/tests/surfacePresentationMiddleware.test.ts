/**
 * The presentation middleware, driven directly.
 *
 * `resolveSurfacePresentation` is pure and already asserted for all four of its
 * outcomes (`useSurfaces.test.ts`). What is NOT pure is the `resident` the
 * middleware feeds it — "is there a route on screen to present over?" — and
 * that question has an answer the route table alone cannot give: a STANDALONE
 * overlay is itself the presentation of the route on screen. The page under it
 * is the blank placeholder its own route renders, so once the overlay is
 * dismissed to make way for a different surface there is nothing left to
 * present over, and cancelling the navigation strands the user on that blank
 * page.
 *
 * The other impure half is the redirect a window that IS a surface takes from
 * its boot URL to its own route. That window's identity lives ONLY in its
 * query string, so the redirect has to carry it rather than consume it.
 *
 * The middleware reaches its collaborators as Nuxt auto-imports — free
 * identifiers resolved off `globalThis` at call time — so they are installed
 * here and the middleware runs unmodified.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  dismissSurfaceOverlay,
  findSurfaceForPath,
  openSurfaceOverlay,
  ownSurface,
  registerSurface,
  resetSurfaces,
  resolveSurfacePresentation,
  useSurfaceOverlay,
  type SurfaceDecl,
} from '../app/composables/useSurfaces'
import {
  MAIN_SHELL_WINDOW_ID,
  SHELL_WINDOW_QUERY,
  shellWindowId,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'
import { samePath } from '../app/utils/routes'
import { viewItem, viewRoutePath } from '../app/utils/detachedView'

const SETTINGS: SurfaceDecl = { id: 'shell.settings', path: '/settings', title: 'Settings' }
const HELP: SurfaceDecl = { id: 'shell.help', path: '/help', title: 'Help' }

const globals = globalThis as Record<string, unknown>

type Middleware = (to: RouteLike, from: RouteLike) => unknown

interface RouteLike {
  path: string
  query: Record<string, unknown>
  matched: unknown[]
}

function route(path: string, query: Record<string, unknown> = {}, matched = 1): RouteLike {
  return { path, query, matched: Array.from({ length: matched }, () => ({})) }
}

let navigations: unknown[]
let openedWindows: string[]
let windowContext: ShellWindowContext
let desktop: boolean
let hydrating: boolean

// `defineNuxtRouteMiddleware` has to exist before the module is evaluated: it
// wraps the handler at import time. Everything else is read per call.
globals.defineNuxtRouteMiddleware = (fn: Middleware) => fn
const middleware = (await import('../app/middleware/surface-presentation.global'))
  .default as unknown as Middleware

beforeEach(() => {
  navigations = []
  openedWindows = []
  windowContext = { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' }
  desktop = false
  hydrating = false

  globals.useNuxtApp = () => ({
    get isHydrating() {
      return hydrating
    },
  })
  globals.useShellWindow = () => ({
    get value() {
      return windowContext
    },
  })
  globals.useAppConfig = () => ({})
  globals.isDesktopRuntime = () => desktop
  globals.navigateTo = (target: unknown) => {
    navigations.push(target)
    return target
  }
  globals.openSurfaceWindow = (surface: SurfaceDecl) => {
    openedWindows.push(surface.id)
    return Promise.resolve(undefined)
  }
  globals.ownSurface = ownSurface
  globals.samePath = samePath
  globals.SHELL_WINDOW_QUERY = SHELL_WINDOW_QUERY
  globals.findSurfaceForPath = findSurfaceForPath
  globals.useSurfaceOverlay = useSurfaceOverlay
  globals.dismissSurfaceOverlay = dismissSurfaceOverlay
  globals.openSurfaceOverlay = openSurfaceOverlay
  globals.resolveSurfacePresentation = resolveSurfacePresentation

  registerSurface(SETTINGS)
  registerSurface(HELP)
})

afterEach(() => {
  resetSurfaces()
})

describe('a second surface requested while a STANDALONE surface is up', () => {
  test('presents the new surface standalone and lets the navigation through', () => {
    // Cold-loaded /help: the modal stands ON its own route, over the blank
    // placeholder `pages/help.vue` renders.
    openSurfaceOverlay(HELP, { doc: 'x' }, { standalone: true })

    // ⌘, from there.
    const result = middleware(route('/settings'), route('/help', { doc: 'x' }))

    const overlay = useSurfaceOverlay()
    expect(overlay.surface?.id).toBe('shell.settings')
    // Standalone again: there is still nothing behind it but the bare shell.
    expect(overlay.standalone).toBe(true)
    // And the navigation completes, so /help's blank placeholder is left and
    // the address bar names what is on screen.
    expect(result).toBeUndefined()
  })
})

describe('a window that IS a surface keeps its identity in its address', () => {
  // A surface window's identity lives ONLY in its URL — `useShellWindow()`
  // parses `location.search` once and nothing persists the result — so the
  // redirect that walks the window from its boot URL to its own route has to
  // carry the identity along. Dropping it survives until the first reload, at
  // which point the window re-parses an empty search, resolves to the
  // workbench, and this middleware opens a SECOND settings window from inside
  // the settings window.
  const surfaceWindow = (): ShellWindowContext => ({
    id: shellWindowId('surface', SETTINGS.id),
    mode: 'surface',
    item: SETTINGS.id,
  })

  test('the arrival redirect carries the identity to the surface route', () => {
    windowContext = surfaceWindow()

    // Boot: `shellWindowUrl` opens the window at `/` carrying its identity.
    const result = middleware(
      route('/', {
        [SHELL_WINDOW_QUERY.mode]: 'surface',
        [SHELL_WINDOW_QUERY.item]: SETTINGS.id,
      }),
      { path: '/', query: {}, matched: [] },
    )

    expect(navigations).toEqual([
      {
        path: '/settings',
        query: { [SHELL_WINDOW_QUERY.mode]: 'surface', [SHELL_WINDOW_QUERY.item]: SETTINGS.id },
      },
    ])
    expect(result).toBe(navigations[0])
  })

  test('an address on the surface route that lost the identity has it stamped back', () => {
    windowContext = surfaceWindow()

    // An in-window link to `/settings?section=effects` — the deep link's own
    // query survives, the identity is restored alongside it.
    middleware(route('/settings', { section: 'effects' }), route('/'))

    expect(navigations).toEqual([
      {
        path: '/settings',
        query: {
          section: 'effects',
          [SHELL_WINDOW_QUERY.mode]: 'surface',
          [SHELL_WINDOW_QUERY.item]: SETTINGS.id,
        },
      },
    ])
  })

  test('the surface route already carrying its identity is left alone', () => {
    windowContext = surfaceWindow()

    // The loop guard: the redirect above re-enters this middleware, and the
    // second pass must be a no-op or the window navigates forever.
    const result = middleware(
      route('/settings', {
        [SHELL_WINDOW_QUERY.mode]: 'surface',
        [SHELL_WINDOW_QUERY.item]: SETTINGS.id,
      }),
      route('/'),
    )

    expect(navigations).toEqual([])
    expect(result).toBeUndefined()
  })
})

describe('a surface window asked for a DIFFERENT surface', () => {
  // A surface window is still only its own surface, but another surface is not
  // "some other route" to bounce back from: it opens in its own window, the same
  // as it would from the workbench.
  const identity = (item: string) => ({
    [SHELL_WINDOW_QUERY.mode]: 'surface',
    [SHELL_WINDOW_QUERY.item]: item,
  })

  test('the settings window opens the help window and stays put', () => {
    desktop = true
    windowContext = {
      id: shellWindowId('surface', SETTINGS.id),
      mode: 'surface',
      item: SETTINGS.id,
    }

    const result = middleware(route('/help'), route('/settings', identity(SETTINGS.id)))

    expect(openedWindows).toEqual(['shell.help'])
    expect(navigations).toEqual([])
    expect(result).toBe(false)
  })

  test('a detached-view window opens the help window and stays put', () => {
    desktop = true
    const item = viewItem('notes.outline')
    windowContext = { id: shellWindowId('surface', item), mode: 'surface', item }

    const result = middleware(
      route('/help', { doc: 'notes' }),
      route(viewRoutePath('notes.outline'), identity(item)),
    )

    expect(openedWindows).toEqual(['shell.help'])
    expect(navigations).toEqual([])
    expect(result).toBe(false)
  })

  test('in a browser it stays on its own route, identity and all', () => {
    // No OS window to hand the other surface to. Presenting it in place would
    // let the navigation leave this window's route without the `win`/`item`
    // keys, and a reload would then turn the popup into a workbench.
    desktop = false
    const item = viewItem('notes.outline')
    windowContext = { id: shellWindowId('surface', item), mode: 'surface', item }

    middleware(
      route('/help', { doc: 'notes' }),
      route(viewRoutePath('notes.outline'), identity(item)),
    )

    expect(useSurfaceOverlay().surface).toBeNull()
    expect(navigations).toEqual([
      { path: viewRoutePath('notes.outline'), query: { doc: 'notes', ...identity(item) } },
    ])
  })
})

describe('the cases that must not move', () => {
  test('a surface requested from a real resident route is an overlay, and cancels', () => {
    const result = middleware(route('/settings'), route('/apps/notes'))

    const overlay = useSurfaceOverlay()
    expect(overlay.surface?.id).toBe('shell.settings')
    expect(overlay.standalone).toBe(false)
    expect(result).toBe(false)
  })

  test('a second surface requested while a non-standalone overlay is up stays an overlay', () => {
    openSurfaceOverlay(HELP, {}, { standalone: false })

    const result = middleware(route('/settings'), route('/apps/notes'))

    const overlay = useSurfaceOverlay()
    expect(overlay.surface?.id).toBe('shell.settings')
    expect(overlay.standalone).toBe(false)
    expect(result).toBe(false)
  })

  test('cold, with no route on screen at all, is standalone as before', () => {
    const result = middleware(route('/settings'), { path: '/', query: {}, matched: [] })

    const overlay = useSurfaceOverlay()
    expect(overlay.surface?.id).toBe('shell.settings')
    expect(overlay.standalone).toBe(true)
    expect(result).toBeUndefined()
  })

  test('re-requesting the surface already standing refreshes its query and completes', () => {
    openSurfaceOverlay(SETTINGS, { section: 'general' }, { standalone: true })

    const result = middleware(route('/settings', { section: 'effects' }), route('/settings'))

    const overlay = useSurfaceOverlay()
    expect(overlay.query).toEqual({ section: 'effects' })
    expect(result).toBeUndefined()
  })

  test('a desktop runtime still opens a window and stays put', () => {
    desktop = true

    const result = middleware(route('/settings'), route('/apps/notes'))

    expect(openedWindows).toEqual(['shell.settings'])
    expect(useSurfaceOverlay().surface).toBeNull()
    expect(result).toBe(false)
  })

  // `leavingStandalone` answers "is there anything left to present over?",
  // which is the OVERLAY/STANDALONE question. Whether the asking window moves
  // is a different one, and a desktop window never moves while a route is on
  // screen — standalone modal above it or not.
  test('a desktop runtime with a standalone overlay up still opens a window and stays put', () => {
    desktop = true
    openSurfaceOverlay(HELP, {}, { standalone: true })

    const result = middleware(route('/settings'), route('/help'))

    expect(openedWindows).toEqual(['shell.settings'])
    expect(navigations).toEqual([])
    expect(result).toBe(false)
  })

  test('an unregistered path passes untouched', () => {
    const result = middleware(route('/apps/notes'), route('/'))
    expect(result).toBeUndefined()
    expect(useSurfaceOverlay().surface).toBeNull()
  })
})
