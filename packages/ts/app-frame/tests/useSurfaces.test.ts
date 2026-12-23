/**
 * Detached surfaces — the registry, and the presentation decision.
 *
 * Half of the decision is not drivable by Playwright at all: no browser can
 * prove that a desktop runtime opens a second OS window. So the rule is
 * pulled out into a pure, total function and asserted here for every one of
 * its four outcomes, while the browser spec drives only the two a browser
 * can reach.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { computed } from 'vue'
import {
  closeSurfaceOverlay,
  dismissSurfaceOverlay,
  findSurface,
  findSurfaceForPath,
  openSurfaceOverlay,
  ownSurface,
  registerSurface,
  resetSurfaces,
  resolveSurfacePresentation,
  useSurfaceOverlay,
  useSurfaces,
  type SurfaceDecl,
} from '../app/composables/useSurfaces'
import {
  MAIN_SHELL_WINDOW_ID,
  parseShellWindowContext,
  shellWindowId,
  shellWindowUrl,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'

const SETTINGS: SurfaceDecl = {
  id: 'shell.settings',
  path: '/settings',
  title: 'Settings',
}

const WORKBENCH: ShellWindowContext = { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' }
const FOCUSED: ShellWindowContext = { id: 'focus-v1', mode: 'focused', item: 'v1' }
const SETTINGS_WINDOW: ShellWindowContext = {
  id: 'surface-shell_settings',
  mode: 'surface',
  item: 'shell.settings',
}

/** The decision, with the two runtime facts as the only knobs. */
const presentation = (
  window: ShellWindowContext,
  desktop: boolean,
  resident: boolean,
  surface: SurfaceDecl = SETTINGS,
) => resolveSurfacePresentation({ surface, window, desktop, resident })

beforeEach(() => {
  resetSurfaces()
})
afterEach(() => {
  resetSurfaces()
})

describe('the registry names the route; nothing else does', () => {
  test('a path nobody registered is not a surface — the mechanism is inert by default', () => {
    expect(findSurfaceForPath('/settings')).toBeUndefined()
    registerSurface(SETTINGS)
    expect(findSurfaceForPath('/settings')?.id).toBe('shell.settings')
    expect(findSurfaceForPath('/apps/notes')).toBeUndefined()
  })

  test('the trailing slash the BUILT app serves still matches', () => {
    // Nuxt prerenders to `<route>/index.html` and the static server redirects
    // `/settings` → `/settings/`. A bare `===` here would leave the whole
    // mechanism inert in the shipped app while passing in dev.
    registerSurface(SETTINGS)
    expect(findSurfaceForPath('/settings/')?.id).toBe('shell.settings')
  })

  test('a duplicate id is ignored, and the disposer removes BY IDENTITY', () => {
    const dispose = registerSurface(SETTINGS)
    registerSurface({ ...SETTINGS, title: 'Impostor' })
    expect(useSurfaces().value.length).toBe(1)
    expect(findSurface('shell.settings')?.title).toBe('Settings')

    dispose()
    expect(useSurfaces().value.length).toBe(0)

    // Re-registering the same id and disposing the FIRST handle again must not
    // evict the second tenant — the same rule `registerSettings` follows.
    registerSurface(SETTINGS)
    dispose()
    expect(useSurfaces().value.length).toBe(1)
  })

  test('registrations reach a computed reading the registry', () => {
    const ids = computed(() => useSurfaces().value.map((surface) => surface.id))
    expect(ids.value).toEqual([])
    registerSurface(SETTINGS)
    expect(ids.value).toEqual(['shell.settings'])
    registerSurface({ id: 'app.about', path: '/about', title: 'About' })
    expect(ids.value).toEqual(['shell.settings', 'app.about'])
  })
})

describe('the presentation decision', () => {
  test('the loop guard: the surface’s OWN window renders it as a page', () => {
    // THE case. Without it the settings window's own `/settings` load would be
    // intercepted inside the settings window and open another one, forever.
    // And it must hold in a desktop runtime, which is where the loop would be.
    expect(presentation(SETTINGS_WINDOW, true, true)).toBe('page')
    expect(presentation(SETTINGS_WINDOW, true, false)).toBe('page')
    expect(presentation(SETTINGS_WINDOW, false, true)).toBe('page')
  })

  test('a surface window is one surface — it does not host another one', () => {
    const other: SurfaceDecl = { id: 'app.about', path: '/about', title: 'About' }
    expect(presentation(SETTINGS_WINDOW, true, true, other)).toBe('window')
  })

  test('a desktop runtime opens a window from every OTHER window', () => {
    expect(presentation(WORKBENCH, true, true)).toBe('window')
    expect(presentation(FOCUSED, true, true)).toBe('window')
  })

  test('a browser overlays when there is a route to stay on, and stands alone when there is not', () => {
    expect(presentation(WORKBENCH, false, true)).toBe('overlay')
    expect(presentation(WORKBENCH, false, false)).toBe('standalone')
    expect(presentation(FOCUSED, false, true)).toBe('overlay')
  })

  test('`ownSurface` answers only for a window that IS a registered surface', () => {
    expect(ownSurface(WORKBENCH)).toBeUndefined()
    expect(ownSurface(FOCUSED)).toBeUndefined()
    // A window claiming a surface nobody registered is not that surface.
    expect(ownSurface(SETTINGS_WINDOW)).toBeUndefined()
    registerSurface(SETTINGS)
    expect(ownSurface(SETTINGS_WINDOW)?.id).toBe('shell.settings')
  })
})

describe('the window identity a surface window carries', () => {
  test('the id is DERIVED from the surface id, so opening twice raises one window', () => {
    expect(shellWindowId('surface', 'shell.settings')).toBe('surface-shell_settings')
    expect(shellWindowId('surface', 'shell.settings')).toBe(
      shellWindowId('surface', 'shell.settings'),
    )
    // A dot is not in the Tauri label charset, so it is folded rather than
    // passed through to fail at window-creation time. The `surface-*` glob in
    // `capabilities/shell-windows.json` has to match the folded form.
    expect(shellWindowId('surface', 'shell.settings')).not.toContain('.')
  })

  test('a surface window and a focused window cannot collide on a label', () => {
    expect(shellWindowId('surface', 'v1')).not.toBe(shellWindowId('focused', 'v1'))
  })

  test('the identity round-trips through the URL the opener builds', () => {
    const url = shellWindowUrl('surface', 'shell.settings')
    expect(url).toBe('/?win=surface&item=shell.settings')
    expect(parseShellWindowContext(url.slice(url.indexOf('?')))).toEqual(SETTINGS_WINDOW)
  })

  test('the window boots at `/` and carries the deep link’s own query with it', () => {
    // A deep link into a section must survive the trip into a new window. Why
    // the boot path stays `/`: `shellWindowUrl` in `useShellWindow.ts`.
    const url = shellWindowUrl('surface', 'shell.settings', '/', { section: 'shell.effects' })
    expect(url.startsWith('/?')).toBe(true)
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1))
    expect(params.get('section')).toBe('shell.effects')
    expect(params.get('win')).toBe('surface')
    expect(params.get('item')).toBe('shell.settings')
  })

  test('a window that cannot say WHICH surface it is degrades to the workbench', () => {
    expect(parseShellWindowContext('?win=surface')).toEqual(WORKBENCH)
  })
})

describe('the modal’s state', () => {
  test('opening carries the requested query, and closing clears it', () => {
    registerSurface(SETTINGS)
    const overlay = useSurfaceOverlay()
    expect(overlay.surface).toBeNull()

    openSurfaceOverlay(SETTINGS, { section: 'shell.effects' })
    expect(overlay.surface?.id).toBe('shell.settings')
    expect(overlay.query).toEqual({ section: 'shell.effects' })
    expect(overlay.standalone).toBe(false)

    closeSurfaceOverlay()
    expect(overlay.surface).toBeNull()
    expect(overlay.query).toEqual({})
  })

  test('the query is COPIED, so the modal cannot write back into the caller’s object', () => {
    const requested = { section: 'shell.icons' }
    openSurfaceOverlay(SETTINGS, requested)
    useSurfaceOverlay().query = { section: 'shell.effects' }
    expect(requested.section, 'the caller’s object is untouched').toBe('shell.icons')
  })

  test('standalone is remembered, because only standalone has somewhere to close TO', () => {
    openSurfaceOverlay(SETTINGS, {}, { standalone: true })
    expect(useSurfaceOverlay().standalone).toBe(true)
    dismissSurfaceOverlay()
    expect(useSurfaceOverlay().standalone).toBe(false)
  })
})
