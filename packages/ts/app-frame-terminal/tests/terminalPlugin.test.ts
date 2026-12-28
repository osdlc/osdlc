/**
 * The Nuxt plugin's transport selection against the frame's real
 * registry and access state: Nuxt's auto-imports are globals here, the network
 * is a fake `fetch`. Without the `terminal` permission the module is absent
 * (no panel, commands or settings); with it, the page's own origin is the host,
 * in token mode when it serves a token and in cookie mode on a 404.
 */
import { computed, ref } from 'vue'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  defineModule,
  defineServiceKey,
  disposeModules,
  registerModule,
  useContributions,
  modulePermitted,
} from '@osdlc/app-frame/app/composables/useContributions'
import { provideAccess, resetAccess, can } from '@osdlc/app-frame/app/composables/useAccess'
import { registerSettings, useSettingsSections } from '@osdlc/app-frame/app/composables/useSettings'
import { resolveWindowCommands } from '@osdlc/app-frame/app/composables/useShellWindow'
import { useContextKeys } from '@osdlc/app-frame/app/composables/useContextKeys'
import { useKeybindingRegistry } from '@osdlc/app-frame/app/composables/useKeybindings'
import { pickPress } from '@osdlc/app-frame/app/utils/keybindingRegistry'
import { isAppChord, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'
import { registerTabSource } from '@osdlc/app-frame/app/composables/useTabSources'
import {
  createMemoryBackend,
  publishShell,
  resetShellChannel,
  setShellChannelBackend,
  subscribeShell,
} from '@osdlc/app-frame/app/composables/useShellChannel'
import { ALL_PERMISSIONS, type AccessState } from '@osdlc/app-frame/app/utils/access'
import { useTerminalRuntime } from '@osdlc/terminal-vue/module'

// The same values `@osdlc/terminal-vue` uses for its settings topic and storage key.
const TERMINAL_SETTINGS_TOPIC = 'settings.terminal'
const SETTINGS_STORAGE_KEY = 'osdlc.terminal.settings.v1'

const ADMIN: AccessState = { context: 'webRemote', grant: 'admin', permissions: ALL_PERMISSIONS }
const FULL: AccessState = { context: 'webRemote', grant: 'full', permissions: ['write'] }

let plugin: () => void
const calls: { url: string; token: string | undefined }[] = []
let tokenStatus = 200

beforeAll(async () => {
  Object.assign(globalThis, {
    defineNuxtPlugin: (fn: () => void) => fn,
    defineModule,
    defineServiceKey,
    registerModule,
    can,
    registerSettings,
    registerContextMenu: () => () => {},
    registerDeepLink: () => () => {},
    useWindowCommands: () =>
      computed(() =>
        resolveWindowCommands(
          useContributions().commands,
          { id: 'main', mode: 'workbench' } as never,
          { runtime: 'web', os: 'linux' },
        ),
      ),
    useContextKeys,
    useDsOs: () => ({ os: ref('linux') }),
    useShellWindow: () => ref({ id: 'main', mode: 'workbench' }),
    useActivePanelRegion: () => ref(undefined),
    useViewHost: () => ({ canDetach: () => false, detach: () => {}, hiddenInstances: () => [] }),
    useContextMenu: () => ({ openFor: () => {} }),
    useKeybindingRegistry,
    pickPress,
    isAppChord,
    matchChord,
    parseChord,
    parseViewItem: () => undefined,
    publishShell,
    subscribeShell,
    registerTabSource,
    subjectDirectory: () => undefined,
  })
  plugin = (await import('../app/plugins/terminal.client.ts')).default as never
})

beforeEach(() => {
  calls.length = 0
  tokenStatus = 200
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/terminal/token')) {
        return tokenStatus === 200
          ? new Response(JSON.stringify({ token: 'boot-1' }), { status: 200 })
          : new Response('', { status: tokenStatus })
      }
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url, token: headers['x-terminal-token'] })
      const body = url.endsWith('/profiles') ? [{ id: 'sh', path: '/bin/sh' }] : []
      return new Response(JSON.stringify(body), { status: 200 })
    }),
  )
})
afterEach(() => {
  disposeModules()
  resetAccess()
  resetShellChannel()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const terminalCommands = () =>
  resolveWindowCommands(useContributions().commands, { id: 'main', mode: 'workbench' } as never, {
    runtime: 'web',
    os: 'linux',
  }).filter((c) => c.id.startsWith('terminal.'))

describe('the terminal plugin', () => {
  test('without the terminal permission the module is absent', async () => {
    provideAccess({ load: async () => FULL })
    plugin()
    await vi.waitFor(() => expect(can('write')).toBe(true))
    expect(terminalCommands()).toEqual([])
    expect(useContributions().panels.some((p) => p.id === 'terminal.panel')).toBe(false)
    expect(useSettingsSections().value.some((s) => s.id.startsWith('terminal'))).toBe(false)
    // The status bar counts the permitted modules, so the transport's module goes too.
    expect(useContributions().experiences.filter(modulePermitted)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  test('with the permission and a token endpoint it connects in token mode', async () => {
    provideAccess({ load: async () => ADMIN })
    plugin()
    await vi.waitFor(() => expect(terminalCommands().length).toBeGreaterThan(0))
    await useTerminalRuntime()
      .controller.open()
      .catch(() => {}) // the fake host spawns nothing
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0]!.token).toBe('boot-1')
  })

  test('with the permission and a 404 token endpoint it connects in cookie mode', async () => {
    tokenStatus = 404
    provideAccess({ load: async () => ADMIN })
    plugin()
    await vi.waitFor(() => expect(terminalCommands().length).toBeGreaterThan(0))
    await useTerminalRuntime()
      .controller.open()
      .catch(() => {}) // the fake host spawns nothing
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0]!.token).toBeUndefined()
    expect(calls[0]!.url).toContain('/api/terminal/')
  })

  test('terminal settings travel between windows over the shell channel', async () => {
    const backend = createMemoryBackend()
    setShellChannelBackend(backend)
    const topics: string[] = []
    backend.subscribe((m) => void topics.push(m.topic))
    provideAccess({ load: async () => ADMIN })
    plugin()
    await vi.waitFor(() => expect(terminalCommands().length).toBeGreaterThan(0))
    const settings = useTerminalRuntime().controller.settings

    // A change made here is announced.
    settings.set({ fontSize: 18 })
    expect(topics).toEqual([TERMINAL_SETTINGS_TOPIC])

    // Another window (the desktop Settings window) wrote to storage and said so.
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...settings.get(), fontSize: 20, detachedClose: 'kill' }),
    )
    backend.publish({ topic: TERMINAL_SETTINGS_TOPIC, origin: 'another-window' })
    expect(settings.get()).toMatchObject({ fontSize: 20, detachedClose: 'kill' })
  })
})
