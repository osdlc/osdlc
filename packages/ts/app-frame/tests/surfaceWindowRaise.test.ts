/**
 * Raising a surface window that is already open (desktop only).
 *
 * The settings window is single-instance: a second `/settings?section=X` finds
 * the open window and focuses it. A raise never loads the URL that carried
 * `?section=`, so the query has to reach the open window another way, or the
 * window comes forward on whatever pane it was showing. The browser overlay
 * already moves the pane on a re-request; this is the desktop half.
 *
 * Two realms, stood in for at the channel seam the same way
 * `useShellChannel.test.ts` does: the sender is this realm, and the receiver is
 * handed a message bearing a foreign origin.
 */
import { ref } from 'vue'
import { afterEach, describe, expect, test, vi } from 'vitest'

const focused: string[] = []

vi.mock('../app/utils/runtime', () => ({ isDesktopRuntime: () => true }))
// No test here mounts the surfaces plugin's components.
vi.mock('../app/components/SettingsSurface.vue', () => ({ default: {} }))
vi.mock('../app/components/HelpSurface.vue', () => ({ default: {} }))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    // Every label is already open: the raise branch is the one under test.
    getByLabel: async (label: string) => ({
      setFocus: async () => void focused.push(label),
    }),
  },
}))

import {
  resetShellChannel,
  setShellChannelBackend,
  type ShellChannelBackend,
  type ShellMessage,
} from '../app/composables/useShellChannel'
import {
  SURFACE_QUERY_TOPIC,
  followSurfaceQuery,
  openSurfaceWindow,
  ownSurface,
  registerSurface,
  resetSurfaces,
  type SurfaceDecl,
} from '../app/composables/useSurfaces'
import { shellWindowId, type ShellWindowContext } from '../app/composables/useShellWindow'

/** A backend standing in for every other window. */
function remote() {
  const sent: ShellMessage[] = []
  let receive: ((message: ShellMessage) => void) | null = null
  const backend: ShellChannelBackend = {
    publish: (message) => void sent.push(message),
    subscribe(handler) {
      receive = handler
      return () => {
        receive = null
      }
    },
  }
  setShellChannelBackend(backend)
  return {
    sent,
    deliver(topic: string, value: unknown) {
      receive?.({ topic, value, origin: 'other-realm' })
    },
  }
}

const settings: SurfaceDecl = { id: 'shell.settings', path: '/settings', title: 'Settings' }

afterEach(() => {
  resetShellChannel()
  resetSurfaces()
  focused.splice(0)
})

describe('raising an open surface window', () => {
  test('a deep link that raises the window still sends it the requested query', async () => {
    const wire = remote()
    const result = await openSurfaceWindow(settings, { section: 'shell.appearance' })
    expect(result).toBe('focused')
    expect(focused).toEqual([shellWindowId('surface', settings.id)])
    expect(wire.sent.map(({ topic, value }) => ({ topic, value }))).toEqual([
      {
        topic: SURFACE_QUERY_TOPIC,
        value: {
          id: shellWindowId('surface', settings.id),
          query: { section: 'shell.appearance' },
        },
      },
    ])
  })

  // The overlay's re-request sets `overlay.query = query` even when it is
  // empty, which puts the pane back on the first section. The window does the
  // same: a bare `/settings` is a navigation too, not a plain raise.
  test('a re-request with no query sends the empty query, as the overlay applies it', async () => {
    const wire = remote()
    expect(await openSurfaceWindow(settings)).toBe('focused')
    expect(wire.sent.map(({ topic, value }) => ({ topic, value }))).toEqual([
      {
        topic: SURFACE_QUERY_TOPIC,
        value: { id: shellWindowId('surface', settings.id), query: {} },
      },
    ])
  })

  test('the surface window the query names moves to it; any other window ignores it', () => {
    const wire = remote()
    registerSurface(settings)
    const moves: unknown[] = []
    const id = shellWindowId('surface', settings.id)
    const stop = followSurfaceQuery(
      { id, mode: 'surface', item: settings.id },
      (to) => void moves.push(to),
    )
    const stopOther = followSurfaceQuery(
      { id: 'main', mode: 'workbench' },
      (to) => void moves.push({ wrongWindow: to }),
    )

    wire.deliver(SURFACE_QUERY_TOPIC, { id, query: { section: 'shell.appearance' } })
    expect(moves).toEqual([{ path: '/settings', query: { section: 'shell.appearance' } }])
    stop()
    stopOther()
  })

  // The receiving half as the app wires it: the frame's surfaces plugin, booted
  // inside the settings window, hands the message to its router. The surface
  // middleware then stamps the window identity back on (covered in
  // `surfacePresentationMiddleware.test.ts`).
  test('the surfaces plugin moves an open settings window to the requested section', async () => {
    const wire = remote()
    const id = shellWindowId('surface', settings.id)
    const replaced: unknown[] = []
    // Booted as some other window; the identity state is replaced after the
    // plugin runs, and the plugin must follow the state, not its first value.
    const shellWindow = ref<ShellWindowContext>({ id: 'main', mode: 'workbench' })
    const globals = globalThis as Record<string, unknown>
    const installed = {
      defineNuxtPlugin: (fn: unknown) => fn,
      useRouter: () => ({
        replace: async (to: unknown) => void replaced.push(to),
        push: async () => undefined,
      }),
      useShellWindow: () => shellWindow,
      usePlatform: () => ({ commands: [] }),
      useHiddenSettings: () => ({ value: [] }),
      followSurfaceQuery,
      registerSurface,
      ownSurface,
    }
    Object.assign(globals, installed)
    try {
      const plugin = (await import('../app/plugins/surfaces.client'))
        .default as unknown as () => void
      plugin()
      shellWindow.value = { id, mode: 'surface', item: settings.id }
      wire.deliver(SURFACE_QUERY_TOPIC, { id, query: { section: 'shell.appearance' } })
      expect(replaced).toEqual([{ path: '/settings', query: { section: 'shell.appearance' } }])
    } finally {
      for (const name of Object.keys(installed)) delete globals[name]
    }
  })
})
