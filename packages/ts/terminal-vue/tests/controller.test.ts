/**
 * The controller's lifecycle edges: reload races, a failed kill, teardown while a
 * spawn is pending, which profile a command spawn carries, docking, and closing,
 * moving and reopening tabs.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createTerminalController,
  LAYOUT_STORAGE_PREFIX,
  type ControllerOptions,
} from '../src/module/controller.ts'
import { PANEL_INSTANCE, tabInstanceKey } from '../src/module/detach.ts'
import { createSettingsStore, normalizeSettings } from '../src/core/settings.ts'
import { activeLeaf, sessionIds } from '../src/core/layout.ts'
import { TerminalHttpError } from '../src/core/ws-transport.ts'
import type { TerminalClient } from '../src/core/client.ts'
import type { Profile, SessionInfo, TerminalTransport } from '../src/core/transport.ts'

const info = (id: string): SessionInfo => ({
  id,
  pid: 1,
  cwd: '/work',
  title: `sh-${id}`,
  cols: 80,
  rows: 24,
  exit: null,
  lastCommand: null,
  lastExit: null,
  foregroundPid: null,
  attachments: 0,
})

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function transportOf(overrides: Partial<TerminalTransport> = {}) {
  let n = 0
  const transport: TerminalTransport = {
    profiles: async () => [{ id: 'zsh', path: '/bin/zsh' } as Profile],
    spawn: vi.fn(async () => info(`s${++n}`)),
    list: async () => [],
    attach: async () => {
      throw new Error('not attached under test')
    },
    kill: vi.fn(async () => {}),
    ...overrides,
  }
  return transport
}

function storageWith(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
  }
}

function make(
  transport: TerminalTransport,
  storage = storageWith(),
  settingsStorage = storageWith(),
  extra: Partial<ControllerOptions> = {},
) {
  const reveal = vi.fn()
  const controller = createTerminalController({
    transport,
    settings: createSettingsStore(settingsStorage),
    storage,
    windowKey: 'w',
    reveal,
    attachTimeoutMs: 20,
    ...extra,
  })
  return { controller, reveal, storage }
}

afterEach(() => vi.restoreAllMocks())

describe('restore', () => {
  test('a terminal spawned while list() is pending survives the restore', async () => {
    // Store a layout holding s1, as a previous page load would have left.
    const first = make(transportOf())
    await first.controller.open()
    const stored = first.storage.setItem.mock.calls.at(-1)![1]

    const list = deferred<SessionInfo[]>()
    const transport = transportOf({ list: () => list.promise })
    // Name the spawned session s9 so it cannot collide with the stored s1.
    transport.spawn = vi.fn(async () => info('s9'))
    const { controller } = make(transport, storageWith({ [LAYOUT_STORAGE_PREFIX + 'w']: stored }))

    const restoring = controller.restore()
    await controller.open() // ctrl+` pressed before the host answered
    list.resolve([info('s1')])
    await restoring

    expect(sessionIds(controller.layout()).sort()).toEqual(['s1', 's9'])
    // The terminal the user just opened stays the active tab.
    const active = controller.layout().tabs.find((t) => t.id === controller.layout().activeTab)!
    expect(sessionIds({ tabs: [active], activeTab: active.id })).toEqual(['s9'])
  })

  test('a host that cannot be reached leaves the stored layout for the next reload', async () => {
    const first = make(transportOf())
    await first.controller.open()
    const key = LAYOUT_STORAGE_PREFIX + 'w'
    const storage = storageWith({ [key]: first.storage.setItem.mock.calls.at(-1)![1] })
    const { controller } = make(
      transportOf({ list: async () => Promise.reject(new Error('host down')) }),
      storage,
    )
    await controller.restore()
    expect(sessionIds(JSON.parse(storage.getItem(key)!))).toEqual(['s1'])

    // The host is back: the next reload shows the terminal again.
    const again = make(transportOf({ list: async () => [info('s1')] }), storage)
    await again.controller.restore()
    expect(sessionIds(again.controller.layout())).toEqual(['s1'])
  })

  test('a terminal opened after a failed restore keeps the stored tabs in storage', async () => {
    const first = make(transportOf())
    await first.controller.open()
    const key = LAYOUT_STORAGE_PREFIX + 'w'
    const storage = storageWith({ [key]: first.storage.setItem.mock.calls.at(-1)![1] })
    const { controller } = make(
      transportOf({
        list: async () => Promise.reject(new Error('host down')),
        spawn: vi.fn(async () => info('s2')),
      }),
      storage,
    )
    await controller.restore()
    await controller.open()
    expect(sessionIds(controller.layout())).toEqual(['s2'])
    expect(sessionIds(JSON.parse(storage.getItem(key)!))).toEqual(['s1', 's2'])

    // The host is back: the next reload shows both.
    const again = make(transportOf({ list: async () => [info('s1'), info('s2')] }), storage)
    await again.controller.restore()
    expect(sessionIds(again.controller.layout())).toEqual(['s1', 's2'])
  })

  test('a terminal opened while a restore is failing keeps the stored tabs in storage', async () => {
    const first = make(transportOf())
    await first.controller.open()
    const key = LAYOUT_STORAGE_PREFIX + 'w'
    const storage = storageWith({ [key]: first.storage.setItem.mock.calls.at(-1)![1] })
    let fail!: (e: Error) => void
    const { controller } = make(
      transportOf({
        list: () => new Promise((_, reject) => (fail = reject)),
        spawn: vi.fn(async () => info('s2')),
      }),
      storage,
    )
    const restoring = controller.restore()
    await controller.open() // ctrl+` pressed before the host answered
    fail(new Error('host down'))
    await restoring
    expect(sessionIds(JSON.parse(storage.getItem(key)!))).toEqual(['s1', 's2'])
  })

  test('a stored session that has exited is dropped and forgotten by the host', async () => {
    const first = make(transportOf())
    await first.controller.open()
    await first.controller.open()
    const stored = first.storage.setItem.mock.calls.at(-1)![1]
    const transport = transportOf({
      list: async () => [info('s1'), { ...info('s2'), exit: { code: 0, signal: null } }],
    })
    const { controller } = make(transport, storageWith({ [LAYOUT_STORAGE_PREFIX + 'w']: stored }))
    await controller.restore()
    expect(sessionIds(controller.layout())).toEqual(['s1'])
    expect(vi.mocked(transport.kill).mock.calls).toEqual([['s2']])
  })

  test('an exited session another window still shows is left to that window', async () => {
    const first = make(transportOf())
    await first.controller.open()
    const stored = first.storage.setItem.mock.calls.at(-1)![1]
    const transport = transportOf({
      // A detached window is attached to it, showing its final screen.
      list: async () => [{ ...info('s1'), exit: { code: 0, signal: null }, attachments: 1 }],
    })
    const { controller } = make(transport, storageWith({ [LAYOUT_STORAGE_PREFIX + 'w']: stored }))
    await controller.restore()
    expect(sessionIds(controller.layout())).toEqual([])
    expect(transport.kill).not.toHaveBeenCalled()
  })
})

describe('storage that throws', () => {
  test('restore resolves with nothing to show', async () => {
    const storage = storageWith()
    storage.getItem = () => {
      throw new DOMException('denied', 'SecurityError')
    }
    const { controller } = make(transportOf(), storage)
    await expect(controller.restore()).resolves.toBeUndefined()
    expect(controller.layout().tabs).toEqual([])
  })
})

describe('kill', () => {
  test('a host failure keeps the tab, logs, and does not reject', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({
      kill: vi.fn(async () => Promise.reject(new Error('host down'))),
    })
    const { controller } = make(transport)
    await controller.open()

    await expect(controller.kill()).resolves.toBeUndefined()
    expect(sessionIds(controller.layout())).toEqual(['s1'])
    expect(controller.meta('s1')).toBeDefined()
    expect(warn).toHaveBeenCalled()
  })

  test.each([
    ['http 404', () => new TerminalHttpError(404, 'no session s1')],
    ['tauri string', () => 'no session s1'],
    ['tauri Error', () => new Error('no session s1')],
  ])('a session the host already ended (%s) drops the tab without a warning', async (_n, make_) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({ kill: vi.fn(async () => Promise.reject(make_())) })
    const { controller } = make(transport)
    await controller.open()

    await expect(controller.kill()).resolves.toBeUndefined()
    expect(sessionIds(controller.layout())).toEqual([])
    expect(controller.meta('s1')).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })

  test('a 404 that is not the host saying "no session" keeps the tab', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({
      kill: vi.fn(async () => Promise.reject(new TerminalHttpError(404, 'Not Found'))),
    })
    const { controller } = make(transport)
    await controller.open()
    await controller.kill()
    expect(sessionIds(controller.layout())).toEqual(['s1'])
  })

  test('a running session the kill ended is killed again once it exits, so the host forgets it', async () => {
    let exited = false
    const transport = transportOf({
      // The host keeps an exited session listed until it is killed again.
      list: async () => [
        exited ? { ...info('s1'), exit: { code: 1, signal: 'Hangup: 1' } } : info('s1'),
      ],
    })
    vi.mocked(transport.kill).mockImplementation(async () => {
      exited = true
    })
    const { controller } = make(transport)
    await controller.open()
    await controller.kill()
    expect(sessionIds(controller.layout())).toEqual([])
    await vi.waitFor(() => expect(vi.mocked(transport.kill).mock.calls).toEqual([['s1'], ['s1']]))
  })

  test('a 500 keeps the tab', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({
      kill: vi.fn(async () => Promise.reject(new TerminalHttpError(500, 'io: boom'))),
    })
    const { controller } = make(transport)
    await controller.open()
    await controller.kill()
    expect(sessionIds(controller.layout())).toEqual(['s1'])
  })
})

describe('sessionExited', () => {
  const clean = { code: 0, signal: null }
  const failed = { code: 3, signal: null }
  const byName = { code: 0, signal: 'Hangup: 1' }

  test('a clean exit removes the pane from its split, then the tab, and the host forgets both', async () => {
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    await controller.split('right')
    expect(await controller.sessionExited('s2', clean)).toBe(true)
    expect(sessionIds(controller.layout())).toEqual(['s1'])
    expect(controller.layout().tabs[0]!.root.kind).toBe('leaf')
    expect(controller.canReopen()).toBe(false)
    expect(await controller.sessionExited('s1', clean)).toBe(true)
    expect(controller.layout().tabs).toEqual([])
    expect(controller.canReopen()).toBe(true)
    expect(vi.mocked(transport.kill).mock.calls).toEqual([['s2'], ['s1']])
  })

  test.each([
    ['onCleanExit', failed, false],
    ['onCleanExit', byName, false],
    ['always', failed, true],
    ['never', clean, false],
  ] as const)('%s with %o closes: %s', async (closeOnExit, exit, closes) => {
    const transport = transportOf()
    const { controller } = make(transport)
    controller.settings.set({ closeOnExit })
    await controller.open()
    expect(await controller.sessionExited('s1', exit)).toBe(closes)
    expect(sessionIds(controller.layout())).toEqual(closes ? [] : ['s1'])
    expect(transport.kill).toHaveBeenCalledTimes(closes ? 1 : 0)
    if (!closes) expect(controller.meta('s1')?.exited).toBe(true)
  })

  test('a host that cannot forget the session keeps the pane', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({ kill: vi.fn(async () => Promise.reject(new Error('down'))) })
    const { controller } = make(transport)
    await controller.open()
    expect(await controller.sessionExited('s1', clean)).toBe(false)
    expect(sessionIds(controller.layout())).toEqual(['s1'])
  })

  test('a module disposed while the host is asked leaves the layout alone', async () => {
    const asked = deferred<void>()
    const { controller } = make(transportOf({ kill: vi.fn(() => asked.promise) }))
    await controller.open()
    const closing = controller.sessionExited('s1', clean)
    controller.dispose()
    asked.resolve()
    expect(await closing).toBe(true)
    expect(sessionIds(controller.layout())).toEqual(['s1'])
  })

  test.each([undefined, 'sometimes', 1])('a stored closeOnExit of %s reads as the default', (v) => {
    expect(normalizeSettings({ closeOnExit: v }).closeOnExit).toBe('onCleanExit')
  })
})

describe('wasAttached', () => {
  test('holds from the first client until the session leaves, or is asked for again', async () => {
    const { controller } = make(transportOf({ list: async () => [info('s1')] }))
    await controller.open()
    expect(controller.wasAttached('s1')).toBe(false)
    controller.registerClient('s1', {} as TerminalClient)()
    expect(controller.wasAttached('s1')).toBe(true)
    await controller.discard(PANEL_INSTANCE, controller.serializeInstance(PANEL_INSTANCE), 'redock')
    expect(controller.wasAttached('s1')).toBe(true)
    await controller.reattach('s1')
    expect(controller.wasAttached('s1')).toBe(false)
    controller.registerClient('s1', {} as TerminalClient)
    await controller.kill('s1')
    expect(controller.wasAttached('s1')).toBe(false)
  })
})

describe('dispose', () => {
  test('a spawn that resolves afterwards kills its PTY and touches nothing else', async () => {
    const spawned = deferred<SessionInfo>()
    const transport = transportOf({ spawn: vi.fn(() => spawned.promise) })
    const { controller, reveal, storage } = make(transport)

    const opening = controller.open()
    const rejected = expect(opening).rejects.toThrow(/disposed/)
    await Promise.resolve()
    controller.dispose()
    spawned.resolve(info('late'))
    await rejected

    expect(transport.kill).toHaveBeenCalledWith('late')
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(reveal).not.toHaveBeenCalled()
    expect(controller.layout().tabs).toEqual([])
  })

  test('the PTY a late spawn killed is killed again once it exits, so the host forgets it', async () => {
    const spawned = deferred<SessionInfo>()
    let exited = false
    const transport = transportOf({
      spawn: vi.fn(() => spawned.promise),
      list: async () => [
        exited ? { ...info('late'), exit: { code: 1, signal: 'Hangup: 1' } } : info('late'),
      ],
    })
    vi.mocked(transport.kill).mockImplementation(async () => {
      exited = true
    })
    const { controller } = make(transport)
    const opening = controller.open().catch(() => {})
    await Promise.resolve()
    controller.dispose()
    spawned.resolve(info('late'))
    await opening
    await vi.waitFor(() =>
      expect(vi.mocked(transport.kill).mock.calls).toEqual([['late'], ['late']]),
    )
  })

  test('sendText after dispose rejects at once', async () => {
    const { controller } = make(transportOf())
    controller.dispose()
    await expect(controller.service.sendText('nope', 'x')).rejects.toThrow(/disposed/)
  })

  test('pending sendText waiters reject and listeners are dropped', async () => {
    const { controller } = make(transportOf())
    const listener = vi.fn()
    controller.subscribe(listener)
    const wait = controller.service.sendText('nope', 'x')
    const rejected = expect(wait).rejects.toThrow(/disposed/)
    controller.dispose()
    await rejected
    controller.setUi({ hud: true })
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('command spawns and profiles', () => {
  const settingsWith = (profile: string) =>
    storageWith({ 'sdlc.terminal.settings.v1': JSON.stringify({ defaultProfile: profile }) })

  // `terminal-host` runs the profile and ignores the command when a request names both.
  test.each([
    ['the default profile', { command: 'htop' }],
    ['a profile the caller named', { command: 'htop', profile: 'zsh' }],
  ])('a command is sent without %s, so the host runs it', async (_name, opts) => {
    const transport = transportOf()
    const { controller } = make(transport, storageWith(), settingsWith('zsh'))
    await controller.open({ ...opts, args: ['-d', '5'] })
    expect(vi.mocked(transport.spawn).mock.calls[0]![0]).toEqual({
      command: 'htop',
      args: ['-d', '5'],
    })
  })
})

describe('detach and dock', () => {
  test('a tab docked back takes the title the host has now', async () => {
    let listed = [info('s1'), info('s2')]
    const { controller } = make(transportOf({ list: async () => listed }))
    await controller.open()
    await controller.open()
    const tab = controller.layout().tabs[1]!
    const key = tabInstanceKey(tab.id)
    const params = controller.serializeInstance(key)
    // In its own window the shell ran vim, which set the title and moved the cwd.
    listed = [info('s1'), { ...info('s2'), title: 'vim', cwd: '/elsewhere' }]
    controller.adopt(params, key)
    await vi.waitFor(() =>
      expect(controller.meta('s2')).toMatchObject({ title: 'vim', cwd: '/elsewhere' }),
    )
  })

  test('docking the whole panel keeps a terminal opened here while it was out', async () => {
    const { controller } = make(transportOf({ list: async () => [info('s1'), info('s2')] }))
    await controller.open()
    const params = controller.serializeInstance(PANEL_INSTANCE)
    await controller.open() // 'Terminal: New Terminal' while the panel is in its own window
    controller.adopt(params, PANEL_INSTANCE)
    expect(sessionIds(controller.layout())).toEqual(['s1', 's2'])
  })

  test('a split opened here while the panel was out comes back as a tab of its own', async () => {
    const { controller } = make(transportOf({ list: async () => [info('s1'), info('s2')] }))
    await controller.open()
    const params = controller.serializeInstance(PANEL_INSTANCE)
    // The split acts on the active leaf here, in the tab that left with the panel.
    await controller.split('right')
    controller.adopt(params, PANEL_INSTANCE)
    const tabs = controller.layout().tabs
    expect(tabs.map((t) => sessionIds({ tabs: [t], activeTab: t.id }))).toEqual([['s1'], ['s2']])
    expect(new Set(tabs.map((t) => t.id)).size).toBe(2)
  })

  test('discarding the whole panel keeps a terminal opened here while it was out', async () => {
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    const params = controller.serializeInstance(PANEL_INSTANCE)
    await controller.open()
    await controller.discard(PANEL_INSTANCE, params, 'kill')
    expect(sessionIds(controller.layout())).toEqual(['s2'])
    expect(vi.mocked(transport.kill).mock.calls.map((c) => c[0])).toEqual(['s1'])
  })

  test('a split while the active tab is in its own window opens a tab here', async () => {
    let hidden = ''
    const { controller } = make(
      transportOf({ list: async () => [info('s1'), info('s2')] }),
      storageWith(),
      storageWith(),
      { isTabHidden: (id) => id === hidden },
    )
    await controller.open()
    const [out] = controller.layout().tabs
    const key = tabInstanceKey(out!.id)
    const params = controller.serializeInstance(key)
    hidden = out!.id
    await controller.open({ split: 'right' })
    const shown = controller.layout().tabs.filter((t) => t.id !== hidden)
    expect(sessionIds({ tabs: shown, activeTab: undefined })).toEqual(['s2'])
    // The tab comes back as its window had it; the terminal opened here stays.
    hidden = ''
    controller.adopt(params, key)
    expect(sessionIds(controller.layout())).toEqual(['s1', 's2'])
  })

  test('focusStep passes over a tab that is in its own window', async () => {
    let hidden = ''
    const { controller } = make(transportOf(), storageWith(), storageWith(), {
      isTabHidden: (id) => id === hidden,
    })
    await controller.open()
    await controller.open()
    await controller.open()
    const [a, b] = controller.layout().tabs
    hidden = b!.id
    controller.activateTab(a!.id)
    controller.focusStep(1)
    expect(activeLeaf(controller.layout())?.sessionId).toBe('s3')
    controller.focusStep(-1)
    expect(activeLeaf(controller.layout())?.sessionId).toBe('s1')
  })
})

describe('closing, moving and reopening tabs', () => {
  const ids = (c: ReturnType<typeof make>['controller']) =>
    c.layout().tabs.map((t) => sessionIds({ tabs: [t], activeTab: t.id }).join('+'))
  const activeIds = (c: ReturnType<typeof make>['controller']) =>
    sessionIds({
      tabs: c.layout().tabs.filter((t) => t.id === c.layout().activeTab),
      activeTab: undefined,
    })

  test('closeTab kills every session in the tab and hands focus to the right neighbour', async () => {
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    await controller.open()
    await controller.split('right')
    await controller.open()
    const [, b] = controller.layout().tabs
    controller.activateTab(b!.id)
    await controller.closeTab(b!.id)
    expect(transport.kill).toHaveBeenCalledWith('s2')
    expect(transport.kill).toHaveBeenCalledWith('s3')
    expect(ids(controller)).toEqual(['s1', 's4'])
    expect(activeIds(controller)).toEqual(['s4'])
  })

  test('a close passes over a right neighbour drawn in another window', async () => {
    let hidden: string[] = []
    const { controller } = make(transportOf(), storageWith(), storageWith(), {
      isTabHidden: (id) => hidden.includes(id),
    })
    await controller.open()
    await controller.open()
    await controller.open()
    const [, b, c] = controller.layout().tabs
    hidden = [c!.id]
    controller.activateTab(b!.id)
    await controller.closeTab(b!.id)
    expect(activeIds(controller)).toEqual(['s1'])
  })

  test('closing the last tab hands focus to the left neighbour', async () => {
    const { controller } = make(transportOf())
    await controller.open()
    await controller.open()
    const [, b] = controller.layout().tabs
    await controller.closeTab(b!.id)
    expect(activeIds(controller)).toEqual(['s1'])
  })

  test('a tab whose kill fails stays and is not offered for reopen', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf({ kill: vi.fn(async () => Promise.reject(new Error('busy'))) })
    const { controller } = make(transport)
    await controller.open()
    await controller.closeTab(controller.layout().tabs[0]!.id)
    expect(ids(controller)).toEqual(['s1'])
    expect(controller.canReopen()).toBe(false)
  })

  test('reopen starts a shell in the closed tab’s cwd, with its title, where it was', async () => {
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    await controller.open()
    await controller.open()
    controller.report('s2', { cwd: '/proj', title: 'vim notes.md' })
    expect(controller.canReopen()).toBe(false)
    await controller.closeTab(controller.layout().tabs[1]!.id)
    expect(controller.canReopen()).toBe(true)

    await controller.reopenClosed()
    expect(transport.spawn).toHaveBeenLastCalledWith(
      expect.objectContaining({ cwd: '/proj', title: 'vim notes.md' }),
    )
    expect(ids(controller)).toEqual(['s1', 's4', 's3'])
    expect(activeIds(controller)).toEqual(['s4'])
    expect(controller.meta('s4')?.title).toBe('vim notes.md')
    expect(controller.canReopen()).toBe(false)
  })

  test('a kill that empties a tab offers it for reopen, newest first', async () => {
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    await controller.open()
    controller.report('s1', { cwd: '/a' })
    controller.report('s2', { cwd: '/b' })
    await controller.kill('s1')
    await controller.kill('s2')
    await controller.reopenClosed()
    expect(transport.spawn).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/b' }))
    await controller.reopenClosed()
    expect(transport.spawn).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/a' }))
    expect(ids(controller)).toEqual(['s4', 's3'])
  })

  test('killing one pane of a split leaves nothing to reopen', async () => {
    const { controller } = make(transportOf())
    await controller.open()
    await controller.split('right')
    await controller.kill('s2')
    expect(controller.canReopen()).toBe(false)
  })

  test('the reopen stack keeps the newest twenty', async () => {
    const { controller } = make(transportOf())
    for (let i = 0; i < 22; i++) await controller.open()
    for (const tab of controller.layout().tabs) await controller.closeTab(tab.id)
    let reopened = 0
    while (controller.canReopen()) {
      await controller.reopenClosed()
      reopened++
    }
    expect(reopened).toBe(20)
  })

  test('a reopen the host refuses drops the entry, logs, and does not reject', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = transportOf()
    const { controller } = make(transport)
    await controller.open()
    await controller.closeTab(controller.layout().tabs[0]!.id)
    vi.mocked(transport.spawn).mockRejectedValueOnce(new Error('no such directory'))
    const changed = vi.fn()
    controller.subscribe(changed)
    await controller.reopenClosed()
    expect(controller.canReopen()).toBe(false)
    expect(changed).toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
  })

  test('moveTab reorders the tabs and stores the order', async () => {
    const { controller, storage } = make(transportOf())
    await controller.open()
    await controller.open()
    await controller.open()
    controller.moveTab(0, 2)
    expect(ids(controller)).toEqual(['s2', 's3', 's1'])
    const stored = JSON.parse(storage.setItem.mock.calls.at(-1)![1])
    expect(sessionIds(stored)).toEqual(['s2', 's3', 's1'])
    const writes = storage.setItem.mock.calls.length
    controller.moveTab(0, 5)
    expect(storage.setItem.mock.calls.length).toBe(writes)
  })
})
