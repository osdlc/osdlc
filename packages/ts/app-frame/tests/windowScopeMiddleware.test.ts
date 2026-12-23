/**
 * The window-scope middleware's permission arm: a module whose
 * `requiresPermissions` fails is refused once access is known, and passes
 * while it is not (the server enforces; the page's controls gate via `can`).
 * And its identity arm: a focused window's `win`/`item` keys are stamped back
 * onto every in-window navigation, so a reload keeps the window focused.
 * Collaborators are Nuxt auto-imports, installed on `globalThis`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ModuleManifest } from '../app/composables/useContributions'
import { modulePermitted, moduleVisibleInWindow } from '../app/composables/useContributions'
import { provideAccess, resetAccess, useAccess } from '../app/composables/useAccess'
import {
  SHELL_WINDOW_QUERY,
  parseShellWindowContext,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'

const globals = globalThis as Record<string, unknown>
type Middleware = (to: { path: string; query?: Record<string, unknown>; hash?: string }) => unknown

globals.defineNuxtRouteMiddleware = (fn: Middleware) => fn
const middleware = (await import('../app/middleware/window-scope.global'))
  .default as unknown as Middleware

const GATED: ModuleManifest = { id: 'notes', title: 'Notes', requiresPermissions: ['write'] }

let navigations: unknown[]
let windowContext: ShellWindowContext

beforeEach(() => {
  navigations = []
  windowContext = { id: 'main', mode: 'workbench' }
  Object.assign(globals, {
    SHELL_WINDOW_QUERY,
    useShellWindow: () => ({ value: windowContext }),
    findModule: () => GATED,
    activeModuleId: () => 'notes',
    moduleVisibleInWindow,
    modulePermitted,
    useAccess,
    navigateTo: (target: unknown) => {
      navigations.push(target)
      return target
    },
  })
})

afterEach(resetAccess)

describe('window-scope middleware permissions', () => {
  test('ready and denied: redirects home', async () => {
    provideAccess({
      load: async () => ({ context: 'webRemote', grant: 'read', permissions: [] }),
    })
    const access = useAccess()
    await vi.waitFor(() => expect(access.ready.value).toBe(true))

    expect(middleware({ path: '/apps/notes' })).toBe('/')
    expect(navigations).toEqual(['/'])
  })

  test('not ready: passes through', () => {
    provideAccess({ load: () => new Promise(() => {}) })

    expect(middleware({ path: '/apps/notes' })).toBeUndefined()
    expect(navigations).toEqual([])
  })
})

describe('window-scope middleware identity', () => {
  beforeEach(() => {
    windowContext = parseShellWindowContext('?win=focused&item=V')
    globals.findModule = () => undefined
  })

  test('a focused window navigating without its identity gets it stamped back', () => {
    const target = middleware({ path: '/apps/notes', query: { file: 'a.md' }, hash: '#h' })
    expect(target).toEqual({
      path: '/apps/notes',
      query: { file: 'a.md', [SHELL_WINDOW_QUERY.mode]: 'focused', [SHELL_WINDOW_QUERY.item]: 'V' },
      hash: '#h',
    })
    // What a reload of the stamped address parses: the same focused window.
    const query = new URLSearchParams((target as { query: Record<string, string> }).query)
    expect(parseShellWindowContext(`?${query}`)).toEqual(windowContext)
  })

  test('a navigation that carries the identity passes', () => {
    expect(
      middleware({ path: '/apps/notes', query: { win: 'focused', item: 'V' }, hash: '' }),
    ).toBeUndefined()
    expect(navigations).toEqual([])
  })

  test('the workbench window is never stamped', () => {
    windowContext = { id: 'main', mode: 'workbench' }
    expect(middleware({ path: '/apps/notes', query: {}, hash: '' })).toBeUndefined()
    expect(navigations).toEqual([])
  })
})
