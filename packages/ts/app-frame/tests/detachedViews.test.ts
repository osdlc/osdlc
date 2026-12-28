/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Detachable frames: the window identity and message protocol, the
 * FrameBus transports, and the two halves of the detach / dock sequence run
 * against each other in one realm: first over an in-memory bus, then over a real
 * `BroadcastChannel` with the actual `usePanelRegion` filtering the tab.
 */
import { writeFileSync } from 'node:fs'
import { effectScope, shallowRef } from 'vue'
import { useState } from './stubs/nuxtState'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  DEFAULT_WINDOW_CLOSE_POLICY,
  VIEW_QUERY,
  afterFirstPaint,
  resolveWindowClose,
  isFrameMessage,
  parseViewItem,
  parseViewState,
  sanitizeParams,
  selectFrameBusTransport,
  viewItem,
  viewRoutePath,
  type FrameMessage,
} from '../app/utils/detachedView'
import {
  FRAME_BUS_CHANNEL,
  FRAME_BUS_EVENT,
  createFrameBus,
  type FrameBus,
  type TauriEventApi,
} from '../app/composables/useFrameBus'
import {
  DETACH_ACK_TIMEOUT_MS,
  LOST_WINDOW_POLL_MS,
  createDetachedView,
  createViewHost,
  resetDetachedView,
  resetViewHost,
  useDetachedView,
  useViewHost,
  type DetachMeasurement,
} from '../app/composables/useDetachedViews'
import {
  VIEW_COMMAND_IDS,
  VIEW_KEY_DETACHABLE,
  useViewCommands,
  useViewDetachKey,
} from '../app/composables/useViewCommands'
import {
  disposeModules,
  registerModule,
  useContributions,
  type PanelContribution,
} from '../app/composables/useContributions'
import { registerContextMenu, contextMenuItemsFor } from '../app/composables/useContextMenu'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerSettings } from '../app/composables/useSettings'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { movePanel, resetPanelLocations } from '../app/composables/usePanelLocations'
import { resetPanelSelection, usePanelRegion } from '../app/composables/usePanelRegion'
import { ownSurface } from '../app/composables/useSurfaces'
import {
  parseShellWindowContext,
  shellWindowId,
  useShellWindow,
} from '../app/composables/useShellWindow'
import type { OpenShellWindowOptions } from '../app/composables/useShellWindow'

beforeAll(() => {
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink, useState })
})

afterEach(() => {
  resetPanelLocations()
  resetPanelSelection()
  disposeModules()
  resetContextKeys()
  resetViewHost()
  resetDetachedView()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ── fixtures ────────────────────────────────────────────────────────────────

/** A detachable panel whose state is one string, kept outside the component. */
function demoPanel(
  store: { text: string },
  extra: Partial<PanelContribution> = {},
): PanelContribution {
  return {
    id: 'demo.terminal',
    title: 'Terminal',
    location: 'bottom',
    component: {},
    detachable: true,
    serialize: () => ({ text: store.text }),
    restore: (params) => {
      store.text = params.text ?? ''
    },
    ...extra,
  }
}

/** Two in-memory buses joined like two BroadcastChannel endpoints: a send reaches the OTHER. */
function linkedBuses(): [FrameBus, FrameBus] {
  const handlers: [Set<(m: FrameMessage) => void>, Set<(m: FrameMessage) => void>] = [
    new Set(),
    new Set(),
  ]
  const make = (self: 0 | 1): FrameBus => ({
    transport: 'broadcast',
    send: (m) => handlers[1 - self].forEach((h) => h(structuredClone(m))),
    subscribe(h) {
      handlers[self].add(h)
      return () => handlers[self].delete(h)
    },
    close: () => handlers[self].clear(),
  })
  return [make(0), make(1)]
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// ── identity and protocol ───────────────────────────────────────────────────

describe('view identity', () => {
  test('a dotted contribution id round-trips through the item', () => {
    const item = viewItem('demo.terminal', 'main')
    expect(item).toBe('view.demo.terminal.main')
    expect(parseViewItem(item)).toEqual({ contribution: 'demo.terminal', instanceKey: 'main' })
    expect(parseViewItem('shell.settings')).toBeUndefined()
    expect(parseViewItem('view.nodot')).toBeUndefined()
    expect(parseViewItem(undefined)).toBeUndefined()
  })

  test('an instance key with a dot, or an empty one, is refused', () => {
    expect(() => viewItem('a.b', 'x.y')).toThrow(/instance key/)
    expect(() => viewItem('a.b', '')).toThrow(/instance key/)
    expect(() => viewItem('', 'k')).toThrow(/empty/)
  })

  test('the item is a surface window identity, and its label is Tauri-safe', () => {
    const item = viewItem('demo.terminal')
    const id = shellWindowId('surface', item)
    expect(id).toBe('surface-view_demo_terminal_main')
    const ctx = parseShellWindowContext(`?win=surface&item=${item}`)
    expect(ctx).toEqual({ id, mode: 'surface', item })
  })

  test('the window IS the surface at /view/<contribution>, without registering anything', () => {
    const ctx = parseShellWindowContext('?win=surface&item=view.demo.terminal.main')
    expect(ownSurface(ctx)?.path).toBe(viewRoutePath('demo.terminal'))
    expect(ownSurface(ctx)?.path).toBe('/view/demo.terminal')
    // An unknown plain surface is still nothing.
    expect(ownSurface(parseShellWindowContext('?win=surface&item=nope'))).toBeUndefined()
  })
})

describe('message validation', () => {
  const valid: FrameMessage = {
    type: 'dock',
    contribution: 'a.b',
    instanceKey: 'main',
    windowId: 'w',
  }

  test('accepts a well-formed message and rejects everything else', () => {
    expect(isFrameMessage(valid)).toBe(true)
    expect(isFrameMessage({ ...valid, type: 'explode' })).toBe(false)
    expect(isFrameMessage({ ...valid, windowId: 3 })).toBe(false)
    expect(isFrameMessage({ ...valid, firstPaintAt: Number.NaN })).toBe(false)
    expect(isFrameMessage({ ...valid, firstPaintAt: '1' })).toBe(false)
    expect(isFrameMessage({ ...valid, firstPaintAt: 5 })).toBe(true)
    expect(isFrameMessage(null)).toBe(false)
    expect(isFrameMessage('dock')).toBe(false)
  })

  test('params keep strings only; boot state tolerates garbage', () => {
    expect(sanitizeParams({ a: '1', b: 2, c: null })).toEqual({ a: '1' })
    expect(sanitizeParams(undefined)).toEqual({})
    expect(parseViewState('{"a":"1","b":2}')).toEqual({ a: '1' })
    expect(parseViewState('{nope')).toEqual({})
    expect(parseViewState(undefined)).toEqual({})
  })
})

describe('afterFirstPaint', () => {
  test('waits for the second animation frame', () => {
    const frames: Array<() => void> = []
    const fn = vi.fn()
    afterFirstPaint(fn, (cb) => frames.push(cb))
    expect(fn).not.toHaveBeenCalled()
    frames.shift()!()
    expect(fn).not.toHaveBeenCalled()
    frames.shift()!()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('falls back to a macrotask when there is no requestAnimationFrame', async () => {
    const fn = vi.fn()
    // The default parameter reads the global, so stub it away.
    vi.stubGlobal('requestAnimationFrame', undefined)
    afterFirstPaint(fn)
    await flush()
    expect(fn).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

// ── transport selection and the buses ───────────────────────────────────────

describe('FrameBus transport selection', () => {
  test('desktop wins over BroadcastChannel; a browser uses it; nothing means none', () => {
    expect(selectFrameBusTransport({ desktop: true, broadcastChannel: true })).toBe('tauri')
    expect(selectFrameBusTransport({ desktop: false, broadcastChannel: true })).toBe('broadcast')
    expect(selectFrameBusTransport({ desktop: false, broadcastChannel: false })).toBe('none')
  })

  test('createFrameBus picks from the runtime', () => {
    const loadTauri = async (): Promise<TauriEventApi> => ({
      emitTo: async () => {},
      listen: async () => () => {},
    })
    expect(createFrameBus({ desktop: true, loadTauri }).transport).toBe('tauri')
    expect(createFrameBus({ desktop: false }).transport).toBe('broadcast')
    expect(createFrameBus({ desktop: false, broadcastChannel: null }).transport).toBe('none')
  })

  test('the default probe says browser under jsdom', () => {
    const bus = createFrameBus()
    expect(bus.transport).toBe('broadcast')
    bus.close()
  })
})

describe('FrameBus over BroadcastChannel', () => {
  const message: FrameMessage = {
    type: 'detached',
    contribution: 'demo.terminal',
    instanceKey: 'main',
    windowId: 'w1',
    firstPaintAt: 5,
  }

  test('a send reaches the other endpoint and never the sender', async () => {
    const a = createFrameBus({ desktop: false })
    const b = createFrameBus({ desktop: false })
    const onA = vi.fn()
    const onB = vi.fn()
    a.subscribe(onA)
    b.subscribe(onB)
    a.send(message)
    await vi.waitFor(() => expect(onB).toHaveBeenCalledWith(message))
    await flush()
    expect(onA).not.toHaveBeenCalled()
    a.close()
    b.close()
  })

  test('a malformed payload from the channel is dropped', async () => {
    const bus = createFrameBus({ desktop: false })
    const handler = vi.fn()
    bus.subscribe(handler)
    const rogue = new BroadcastChannel(FRAME_BUS_CHANNEL)
    rogue.postMessage({ type: 'detached' })
    rogue.postMessage(message)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    expect(handler).toHaveBeenCalledWith(message)
    rogue.close()
    bus.close()
  })

  test('close releases the channel: later sends and receipts do nothing', async () => {
    const a = createFrameBus({ desktop: false })
    const b = createFrameBus({ desktop: false })
    const onB = vi.fn()
    b.subscribe(onB)
    a.close()
    a.close()
    a.send(message)
    await flush()
    expect(onB).not.toHaveBeenCalled()
    b.close()
  })

  test('with no transport, send is a no-op and nothing is ever delivered', () => {
    const bus = createFrameBus({ desktop: false, broadcastChannel: null })
    const handler = vi.fn()
    bus.subscribe(handler)
    expect(() => bus.send(message)).not.toThrow()
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('FrameBus over Tauri', () => {
  function fakeTauri() {
    const listeners: Array<(e: { payload: unknown }) => void> = []
    const off = vi.fn()
    const api: TauriEventApi = {
      emitTo: vi.fn(async () => {}),
      listen: vi.fn(async (_event, handler) => {
        listeners.push(handler)
        return off
      }),
    }
    return { api, listeners, off }
  }
  const message: FrameMessage = {
    type: 'closed',
    contribution: 'a.b',
    instanceKey: 'main',
    windowId: 'w',
  }

  test('send addresses the main window with the one event name', async () => {
    const { api } = fakeTauri()
    const bus = createFrameBus({ desktop: true, loadTauri: async () => api })
    bus.send(message)
    await vi.waitFor(() =>
      expect(api.emitTo).toHaveBeenCalledWith('main', FRAME_BUS_EVENT, message),
    )
    bus.close()
  })

  test('events are validated and delivered; close unlistens', async () => {
    const { api, listeners, off } = fakeTauri()
    const bus = createFrameBus({ desktop: true, loadTauri: async () => api })
    const handler = vi.fn()
    bus.subscribe(handler)
    await vi.waitFor(() => expect(listeners).toHaveLength(1))
    listeners[0]!({ payload: message })
    listeners[0]!({ payload: { nope: true } })
    expect(handler).toHaveBeenCalledTimes(1)
    bus.close()
    expect(off).toHaveBeenCalledTimes(1)
  })

  test('a close before listen resolves still unlistens once it does', async () => {
    const off = vi.fn()
    let resolveListen!: (off: () => void) => void
    const api: TauriEventApi = {
      emitTo: async () => {},
      listen: () => new Promise((resolve) => (resolveListen = resolve)),
    }
    const bus = createFrameBus({ desktop: true, loadTauri: async () => api })
    await flush()
    bus.close()
    resolveListen(off)
    await vi.waitFor(() => expect(off).toHaveBeenCalledTimes(1))
  })
})

// ── the sequence, in-memory ─────────────────────────────────────────────────

describe('detach and dock between two windows', () => {
  let store: { text: string }
  let detachedStore: { text: string }
  let panelMain: PanelContribution
  let panelDetached: PanelContribution
  let opened: OpenShellWindowOptions[]
  let openResult: 'created' | 'failed'
  let measurements: DetachMeasurement[]

  const setup = (
    policy?: PanelContribution['onWindowClose'],
    windowClosed?: (id: string) => boolean | undefined,
  ) => {
    panelMain = demoPanel(store, { onWindowClose: policy })
    panelDetached = demoPanel(detachedStore, { onWindowClose: policy })
    const [mainBus, detachedBus] = linkedBuses()
    const host = createViewHost({
      bus: mainBus,
      panels: () => [panelMain],
      openWindow: async (options) => {
        opened.push(options)
        return openResult
      },
      windowClosed,
      now: () => 1000,
      onMeasurement: (m) => measurements.push(m),
    })
    /** Boot the detached window from the URL the host opened, as the route does. */
    const boot = (
      closeWindow = vi.fn(),
      storage?: Pick<Storage, 'getItem' | 'setItem'>,
      { withT0 = true } = {},
    ) => {
      const url = new URL(opened.at(-1)!.url, 'http://x')
      const view = createDetachedView({
        bus: detachedBus,
        panels: () => [panelDetached],
        windowId: opened.at(-1)!.id,
        view: parseViewItem(url.searchParams.get('item')!)!,
        params: parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined),
        closeWindow,
        now: () => 1340,
        storage,
        detachedAt: withT0 ? (url.searchParams.get(VIEW_QUERY.t0) ?? undefined) : undefined,
      })
      return { view, closeWindow }
    }
    return { host, boot }
  }

  beforeEach(() => {
    store = { text: 'ls -la' }
    detachedStore = { text: '' }
    opened = []
    openResult = 'created'
    measurements = []
  })

  test('detach opens a surface window whose URL carries the identity, state and start time', async () => {
    const { host } = setup()
    expect(await host.detach('demo.terminal')).toBe('opened')
    const [win] = opened
    expect(win!.id).toBe('surface-view_demo_terminal_main')
    const url = new URL(win!.url, 'http://x')
    expect(url.pathname).toBe('/')
    expect(url.searchParams.get('win')).toBe('surface')
    expect(url.searchParams.get('item')).toBe('view.demo.terminal.main')
    expect(parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined)).toEqual({
      text: 'ls -la',
    })
    expect(url.searchParams.get(VIEW_QUERY.t0)).toBe('1000')
  })

  test('the source keeps the panel until the new window reports detached', async () => {
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    // Window opened, nothing acknowledged: the panel is still in the region.
    expect(host.entries['view.demo.terminal.main']!.status).toBe('opening')
    expect(host.isHidden('demo.terminal')).toBe(false)

    const { view } = boot()
    view.restore()
    // Restored and mounted but not yet painted: still not dropped.
    expect(host.isHidden('demo.terminal')).toBe(false)

    view.reportPainted()
    expect(host.isHidden('demo.terminal')).toBe(true)
    expect(host.entries['view.demo.terminal.main']!.status).toBe('detached')
  })

  test('serialize/restore round trip: the state survives detach and dock', async () => {
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    const { view } = boot()
    view.restore()
    expect(detachedStore.text).toBe('ls -la')
    view.reportPainted()

    // The user keeps working in the detached window.
    detachedStore.text = 'ls -la\nmoon run app-frame:test'
    view.dock()
    expect(store.text).toBe('ls -la\nmoon run app-frame:test')
    expect(host.isHidden('demo.terminal')).toBe(false)
    expect(host.entries['view.demo.terminal.main']).toBeUndefined()
  })

  test('dock closes the detached window and returns the frame', async () => {
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    const { view, closeWindow } = boot()
    view.reportPainted()
    detachedStore.text = 'after'
    view.dock()
    expect(closeWindow).toHaveBeenCalledTimes(1)
    expect(store.text).toBe('after')
    expect(host.canDetach('demo.terminal')).toBe(true)
    // Docking twice does nothing.
    view.dock()
    expect(closeWindow).toHaveBeenCalledTimes(1)
  })

  test('only "Move Back" says the panel was moved back, not a window closed by hand', async () => {
    const { host, boot } = setup()
    const moved: string[] = []
    host.onMovedBack((id) => moved.push(id))
    await host.detach('demo.terminal')
    const first = boot().view
    first.reportPainted()
    first.unload()
    expect(moved).toEqual([])
    expect(host.isHidden('demo.terminal')).toBe(false)
  })

  describe('a detached window that goes without a word', () => {
    const lose = async (states: Array<boolean | undefined>) => {
      vi.useFakeTimers()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      let closed: boolean | undefined = states[0]
      const ctx = setup(undefined, () => closed)
      const moved: string[] = []
      ctx.host.onMovedBack((id) => moved.push(id))
      await ctx.host.detach('demo.terminal')
      const { view } = ctx.boot()
      view.reportPainted()
      store.text = ''
      for (const state of states.slice(1)) {
        closed = state
        vi.advanceTimersByTime(LOST_WINDOW_POLL_MS)
      }
      return { ...ctx, moved, view }
    }

    test('gives its panel back with the state it left with', async () => {
      const { host, moved } = await lose([false, false, true, true])
      expect(store.text).toBe('ls -la')
      expect(host.canDetach('demo.terminal')).toBe(true)
      expect(moved).toEqual(['demo.terminal'])
    })

    test('is given one more check for its last message to arrive', async () => {
      const { host, moved, view } = await lose([false, true])
      expect(host.isHidden('demo.terminal')).toBe(true)
      detachedStore.text = 'late'
      view.dock()
      vi.advanceTimersByTime(LOST_WINDOW_POLL_MS * 3)
      expect(store.text).toBe('late')
      expect(moved).toEqual(['demo.terminal'])
    })

    test('is not taken as lost when one check was wrong', async () => {
      const { host, moved } = await lose([false, true, false, true])
      expect(host.isHidden('demo.terminal')).toBe(true)
      expect(moved).toEqual([])
    })

    test('is not looked for once the host is disposed', async () => {
      const { host } = await lose([false])
      expect(vi.getTimerCount()).toBe(1)
      host.dispose()
      expect(vi.getTimerCount()).toBe(0)
    })

    test('is not raised, which would open a blank window in its place', async () => {
      const { host } = await lose([false, true])
      expect(await host.detach('demo.terminal')).toBe('unavailable')
      expect(opened).toHaveLength(1)
      vi.advanceTimersByTime(LOST_WINDOW_POLL_MS)
      expect(store.text).toBe('ls -la')
    })

    test('is not looked for when its handle never said it was open', async () => {
      const { host } = await lose([undefined, true, true, true])
      expect(host.isHidden('demo.terminal')).toBe(true)
    })
  })

  test('the measurement is first paint minus the detach start', async () => {
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    boot().view.reportPainted()
    expect(measurements).toEqual([
      { contribution: 'demo.terminal', instanceKey: 'main', t0: 1000, firstPaintAt: 1340, ms: 340 },
    ])
    expect(host.measurements).toHaveLength(1)
  })

  test('a window that fails to open leaves the panel in place', async () => {
    openResult = 'failed'
    const { host } = setup()
    expect(await host.detach('demo.terminal')).toBe('failed')
    expect(host.isHidden('demo.terminal')).toBe(false)
    expect(host.canDetach('demo.terminal')).toBe(true)
  })

  test('an unacknowledged detach is rolled back after the timeout', async () => {
    vi.useFakeTimers()
    const { host } = setup()
    await host.detach('demo.terminal')
    expect(host.canDetach('demo.terminal')).toBe(false)
    vi.advanceTimersByTime(DETACH_ACK_TIMEOUT_MS)
    expect(host.entries['view.demo.terminal.main']).toBeUndefined()
    expect(host.canDetach('demo.terminal')).toBe(true)
  })

  test('a rollback closes the window and a late ack is dropped, not half-applied', async () => {
    vi.useFakeTimers()
    const closed: string[] = []
    const [mainBus, detachedBus] = linkedBuses()
    const panel = demoPanel({ text: 'x' })
    const host = createViewHost({
      bus: mainBus,
      panels: () => [panel],
      openWindow: async (o) => {
        opened.push(o)
        return 'created'
      },
      closeWindow: (id) => void closed.push(id),
    })
    await host.detach('demo.terminal')
    vi.advanceTimersByTime(DETACH_ACK_TIMEOUT_MS)
    expect(closed).toEqual([opened[0]!.id])
    detachedBus.send({
      type: 'detached',
      contribution: 'demo.terminal',
      instanceKey: 'main',
      windowId: opened[0]!.id,
    })
    expect(host.isHidden('demo.terminal')).toBe(false)
    expect(host.canDetach('demo.terminal')).toBe(true)
  })

  test('a detach that raises a window left from an earlier main window arms no rollback and keeps the panel', async () => {
    vi.useFakeTimers()
    const closed: string[] = []
    const [mainBus, orphanBus] = linkedBuses()
    const mainStore = { text: 'main' }
    const panel = demoPanel(mainStore)
    // That window booted for a main window that has since reloaded. A raise
    // does not reload it, so it never sends `detached` to this host.
    const host = createViewHost({
      bus: mainBus,
      panels: () => [panel],
      openWindow: async () => 'focused',
      closeWindow: (id) => void closed.push(id),
    })
    expect(await host.detach('demo.terminal')).toBe('opened')
    expect(host.isHidden('demo.terminal'), 'the panel stays in this window').toBe(false)
    expect(host.canDetach('demo.terminal')).toBe(true)
    vi.advanceTimersByTime(DETACH_ACK_TIMEOUT_MS + 1)
    expect(closed, 'the window the person is using stays open').toEqual([])

    // Its state was never serialized from this window, so its dock does not
    // overwrite this window's live panel.
    createDetachedView({
      bus: orphanBus,
      panels: () => [demoPanel({ text: 'typed in the orphan' })],
      windowId: shellWindowId('surface', viewItem('demo.terminal')),
      view: { contribution: 'demo.terminal', instanceKey: 'main' },
      params: {},
      closeWindow: vi.fn(),
    }).dock()
    expect(mainStore.text).toBe('main')
  })

  test('closing during opening under the close policy drops the entry; detach works again', async () => {
    const { host, boot } = setup('close')
    await host.detach('demo.terminal')
    boot().view.unload()
    expect(host.entries['view.demo.terminal.main']).toBeUndefined()
    expect(host.canDetach('demo.terminal')).toBe(true)
  })

  test('a window closed before it acks touches nothing in the main window', async () => {
    const discarded: string[] = []
    const { host, boot } = setup('close')
    panelMain.onWindowDiscard = (key) => void discarded.push(key)
    await host.detach('demo.terminal')
    expect(host.isHidden('demo.terminal')).toBe(false)
    boot().view.unload()
    expect(discarded).toEqual([])
    expect(host.entries['view.demo.terminal.main']).toBeUndefined()

    // Under dock, the main window's state is not overwritten with the window's.
    const docked = setup('dock')
    await docked.host.detach('demo.terminal')
    const { view } = docked.boot()
    detachedStore.text = 'never shown'
    view.unload()
    expect(store.text).toBe('ls -la')
    expect(docked.host.entries['view.demo.terminal.main']).toBeUndefined()
  })

  test('an unknown contribution never reports closed', () => {
    const sent: string[] = []
    const bus: FrameBus = {
      transport: 'none',
      send: (m) => sent.push(m.type),
      subscribe: () => () => {},
      close: vi.fn(),
    }
    createDetachedView({
      bus,
      panels: () => [],
      windowId: 'w',
      view: { contribution: 'nope', instanceKey: 'main' },
      params: {},
      closeWindow: vi.fn(),
    }).unload()
    expect(sent).toEqual([])
  })

  test('an acknowledged detach is not rolled back by the timer', async () => {
    vi.useFakeTimers()
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    boot().view.reportPainted()
    vi.advanceTimersByTime(DETACH_ACK_TIMEOUT_MS * 2)
    expect(host.isHidden('demo.terminal')).toBe(true)
  })

  test('a panel that is not detachable, or unknown, is unavailable', async () => {
    const { host } = setup()
    panelMain.detachable = false
    expect(host.canDetach('demo.terminal')).toBe(false)
    expect(await host.detach('demo.terminal')).toBe('unavailable')
    expect(await host.detach('nothing.here')).toBe('unavailable')
    expect(opened).toHaveLength(0)
  })

  test('detaching an already-detached panel raises its window instead of opening another', async () => {
    const { host, boot } = setup()
    await host.detach('demo.terminal')
    boot().view.reportPainted()
    expect(await host.detach('demo.terminal')).toBe('opened')
    expect(opened).toHaveLength(2)
    expect(opened[1]!.id).toBe(opened[0]!.id)
    expect(opened[1]!.url).toBe('')
  })

  test('a message from another window id, or for an unknown view, is ignored', async () => {
    // Forge a `detached` from a window that is not the one we opened.
    setup()
    const [mainBus, remote] = linkedBuses()
    const guarded = createViewHost({
      bus: mainBus,
      panels: () => [panelMain],
      openWindow: async () => 'created',
    })
    await guarded.detach('demo.terminal')
    remote.send({
      type: 'detached',
      contribution: 'demo.terminal',
      instanceKey: 'main',
      windowId: 'intruder',
    })
    remote.send({ type: 'dock', contribution: 'other.panel', instanceKey: 'main', windowId: 'x' })
    expect(guarded.isHidden('demo.terminal')).toBe(false)
    guarded.dispose()
  })

  test('serialize that throws leaves the panel where it is', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host } = setup()
    panelMain.serialize = () => {
      throw new Error('boom')
    }
    expect(await host.detach('demo.terminal')).toBe('unavailable')
    expect(opened).toHaveLength(0)
    expect(host.canDetach('demo.terminal')).toBe(true)
  })

  describe('onWindowClose', () => {
    test('the default policy is dock', () => {
      expect(DEFAULT_WINDOW_CLOSE_POLICY).toBe('dock')
    })

    test('dock: closing the window returns the frame with its final state', async () => {
      const { host, boot } = setup('dock')
      await host.detach('demo.terminal')
      const { view } = boot()
      view.reportPainted()
      detachedStore.text = 'typed before close'
      view.unload()
      expect(store.text).toBe('typed before close')
      expect(host.entries['view.demo.terminal.main']).toBeUndefined()
      expect(host.isHidden('demo.terminal')).toBe(false)
    })

    test('close: closing the window discards the state and the frame renders fresh', async () => {
      const { host, boot } = setup('close')
      await host.detach('demo.terminal')
      const { view } = boot()
      view.reportPainted()
      detachedStore.text = 'last words'
      view.unload()
      expect(host.entries['view.demo.terminal.main']).toBeUndefined()
      expect(host.isHidden('demo.terminal')).toBe(false)
      expect(store.text).toBe('ls -la')
    })

    test('an unset policy behaves as dock', async () => {
      const { host, boot } = setup(undefined)
      await host.detach('demo.terminal')
      const { view } = boot()
      view.reportPainted()
      view.unload()
      expect(host.isHidden('demo.terminal')).toBe(false)
    })
  })

  describe('sub-view instances', () => {
    test('a detached tab hides only itself: the panel stays, other tabs can still go', async () => {
      const { host, boot } = setup()
      await host.detach('demo.terminal', 't1')
      expect(opened.at(-1)!.id).toBe('surface-view_demo_terminal_t1')
      boot().view.reportPainted()
      expect(host.hiddenInstances('demo.terminal')).toEqual(['t1'])
      expect(host.isHidden('demo.terminal')).toBe(false)
      expect(host.canDetach('demo.terminal', 't1')).toBe(false)
      expect(host.canDetach('demo.terminal', 't2')).toBe(true)
      // The whole panel cannot leave while one of its tabs is out.
      expect(host.canDetach('demo.terminal')).toBe(false)
    })

    test('the key round-trips through serialize, restore and dock', async () => {
      const keys: string[] = []
      panelMain = demoPanel(store, {
        serialize: (key) => (keys.push(`s:${key}`), { text: `tab ${key}` }),
        restore: (params, key) => void keys.push(`r:${key}:${params.text}`),
      })
      const [mainBus, detachedBus] = linkedBuses()
      const host = createViewHost({
        bus: mainBus,
        panels: () => [panelMain],
        openWindow: async (options) => (opened.push(options), 'created'),
      })
      await host.detach('demo.terminal', 't9')
      const url = new URL(opened.at(-1)!.url, 'http://x')
      expect(parseViewItem(url.searchParams.get('item')!)).toEqual({
        contribution: 'demo.terminal',
        instanceKey: 't9',
      })
      const view = createDetachedView({
        bus: detachedBus,
        panels: () => [panelMain],
        windowId: opened.at(-1)!.id,
        view: parseViewItem(url.searchParams.get('item')!)!,
        params: parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined),
        closeWindow: vi.fn(),
      })
      view.restore()
      view.reportPainted()
      view.dock()
      expect(keys).toEqual(['s:t9', 'r:t9:tab t9', 's:t9', 'r:t9:tab t9'])
      expect(host.hiddenInstances('demo.terminal')).toEqual([])
    })

    test('the whole panel going out does not allow a tab, and a tab key may not hold a dot', async () => {
      const { host } = setup()
      await host.detach('demo.terminal')
      expect(host.canDetach('demo.terminal', 't1')).toBe(false)
      await expect(host.detach('demo.terminal', 'a.b')).rejects.toThrow(/instance key/)
    })
  })

  describe('a live close policy and the discard hook', () => {
    test('onWindowClose may be a function, read when the window closes', async () => {
      let policy: 'dock' | 'close' = 'dock'
      expect(resolveWindowClose(() => policy)).toBe('dock')
      policy = 'close'
      expect(resolveWindowClose(() => policy)).toBe('close')
      expect(resolveWindowClose(undefined)).toBe('dock')
    })

    test('close policy hands the final state to onWindowDiscard, in the main window', async () => {
      const discarded: Array<[string, Record<string, string>]> = []
      let policy: 'dock' | 'close' = 'close'
      const { host, boot } = setup(() => policy)
      panelMain.onWindowDiscard = (key, params) => void discarded.push([key, params])
      await host.detach('demo.terminal')
      const { view } = boot()
      view.reportPainted()
      detachedStore.text = 'final'
      view.unload()
      expect(discarded).toEqual([['main', { text: 'final' }]])
      expect(store.text).toBe('ls -la')

      // Flipped to dock before the next close: restored, not discarded.
      policy = 'dock'
      await host.detach('demo.terminal')
      const second = boot().view
      second.reportPainted()
      detachedStore.text = 'kept'
      second.unload()
      expect(discarded).toHaveLength(1)
      expect(store.text).toBe('kept')
    })

    test('discard runs before the panel returns to the region (no remount into the old state)', async () => {
      const { host, boot } = setup('close')
      const seen: boolean[] = []
      // Hidden means the panel is out of the region; at discard it must still be.
      panelMain.onWindowDiscard = () => void seen.push(host.isHidden('demo.terminal'))
      await host.detach('demo.terminal')
      const { view } = boot()
      view.reportPainted()
      view.unload()
      expect(seen).toEqual([true])
      expect(host.isHidden('demo.terminal')).toBe(false)
    })
  })

  describe('a reloaded detached window', () => {
    /** One window's sessionStorage: it survives a reload of that window. */
    const windowStorage = () => {
      const items = new Map<string, string>()
      return {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      }
    }

    test('does not take the panel back with its stale boot state after reporting closed', async () => {
      const storage = windowStorage()
      const { host, boot } = setup()
      await host.detach('demo.terminal')
      const first = boot(vi.fn(), storage).view
      first.restore()
      first.reportPainted()
      detachedStore.text = 'edited in the popup'

      // Cmd+R: `pagehide` reports closed, and the main window docks the panel.
      first.unload()
      expect(store.text).toBe('edited in the popup')
      expect(host.isHidden('demo.terminal')).toBe(false)

      // The same URL boots again. It must not restore the detach-time state.
      detachedStore.text = ''
      const second = boot(vi.fn(), storage).view
      expect(second.released).toBe(true)
      second.restore()
      expect(detachedStore.text).toBe('')
      second.reportPainted()
      expect(host.isHidden('demo.terminal')).toBe(false)

      // Nothing more goes out on its own way out.
      second.unload()
      expect(store.text).toBe('edited in the popup')
    })

    test('closes itself instead of staying open with nothing in it', async () => {
      const storage = windowStorage()
      const { host, boot } = setup()
      await host.detach('demo.terminal')
      const first = boot(vi.fn(), storage).view
      first.reportPainted()
      first.unload()

      // A window left open is the one a later detach on desktop only raises
      // (the `'focused'` branch of `createViewHost`): that detach leaves the
      // panel in the main window, and the raised window stays empty.
      const { view: second, closeWindow } = boot(vi.fn(), storage)
      expect(second.released).toBe(true)
      second.dock()
      expect(closeWindow).toHaveBeenCalledTimes(1)
      expect(host.isHidden('demo.terminal')).toBe(false)
    })

    test('a reload whose earlier load handed nothing back is not released', () => {
      // The panel was not registered yet, so the first load sent no `closed`:
      // the main window never got it back, and the reload may still take it.
      window.sessionStorage.clear()
      vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) =>
        type === 'navigation' ? ([{ type: 'reload' }] as unknown as PerformanceEntryList) : [],
      )
      const input = {
        windowId: 'surface-view_demo_terminal_main',
        view: { contribution: 'demo.terminal', instanceKey: 'main' },
        params: { text: 'boot' },
        detachedAt: '1000',
      }
      const first = useDetachedView(input)
      window.dispatchEvent(new Event('pagehide'))
      expect(first.released).toBe(false)

      resetDetachedView()
      registerModule({ id: 'demo', title: 'Demo', contributes: { panels: [demoPanel(store)] } })
      const reloaded = useDetachedView(input)
      expect(reloaded.released).toBe(false)
      reloaded.unload()
      window.sessionStorage.clear()
    })

    test('a boot URL with no t0 keeps no record, so a later detach is not released', async () => {
      const storage = windowStorage()
      const { host, boot } = setup()
      await host.detach('demo.terminal')
      const first = boot(vi.fn(), storage, { withT0: false }).view
      first.reportPainted()
      first.unload()

      await host.detach('demo.terminal')
      const second = boot(vi.fn(), storage, { withT0: false }).view
      expect(second.released).toBe(false)
    })

    test('one record per view in the window, however many detaches it took', async () => {
      const items = new Map<string, string>()
      const storage = {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      }
      let clock = 1000
      const [mainBus, detachedBus] = linkedBuses()
      const host = createViewHost({
        bus: mainBus,
        panels: () => [demoPanel(store)],
        openWindow: async (options) => {
          opened.push(options)
          return 'created'
        },
        now: () => clock,
      })
      for (const at of [1000, 2000, 3000]) {
        clock = at
        await host.detach('demo.terminal')
        const url = new URL(opened.at(-1)!.url, 'http://x')
        const view = createDetachedView({
          bus: detachedBus,
          panels: () => [demoPanel(detachedStore)],
          windowId: opened.at(-1)!.id,
          view: parseViewItem(url.searchParams.get('item')!)!,
          params: parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined),
          closeWindow: vi.fn(),
          storage,
          detachedAt: url.searchParams.get(VIEW_QUERY.t0) ?? undefined,
        })
        expect(view.released).toBe(false)
        view.reportPainted()
        view.unload()
      }
      expect(items.size).toBe(1)
    })

    test("the window's sessionStorage carries the record across the reload", () => {
      window.sessionStorage.clear()
      registerModule({ id: 'demo', title: 'Demo', contributes: { panels: [demoPanel(store)] } })
      const input = {
        windowId: 'surface-view_demo_terminal_main',
        view: { contribution: 'demo.terminal', instanceKey: 'main' },
        params: { text: 'stale' },
        detachedAt: '1000',
      }
      expect(useDetachedView(input).released).toBe(false)
      window.dispatchEvent(new Event('pagehide'))

      // A reload re-runs the module: a fresh singleton, the same sessionStorage.
      resetDetachedView()
      const reloaded = useDetachedView(input)
      expect(reloaded.released).toBe(true)
      reloaded.unload()
      window.sessionStorage.clear()
    })

    test('a new detach into the same window id is not mistaken for a reload', async () => {
      const storage = windowStorage()
      let clock = 1000
      const [mainBus, detachedBus] = linkedBuses()
      const panel = demoPanel(store)
      const host = createViewHost({
        bus: mainBus,
        panels: () => [panel],
        openWindow: async (options) => {
          opened.push(options)
          return 'created'
        },
        now: () => clock,
      })
      const bootLatest = () => {
        const url = new URL(opened.at(-1)!.url, 'http://x')
        return createDetachedView({
          bus: detachedBus,
          panels: () => [demoPanel(detachedStore)],
          windowId: opened.at(-1)!.id,
          view: parseViewItem(url.searchParams.get('item')!)!,
          params: parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined),
          closeWindow: vi.fn(),
          storage,
          detachedAt: url.searchParams.get(VIEW_QUERY.t0) ?? undefined,
        })
      }
      await host.detach('demo.terminal')
      const first = bootLatest()
      first.reportPainted()
      first.unload()

      clock = 2000
      await host.detach('demo.terminal')
      const second = bootLatest()
      expect(second.released).toBe(false)
      second.restore()
      second.reportPainted()
      expect(host.isHidden('demo.terminal')).toBe(true)
    })
  })

  describe('unload cleanup', () => {
    test('unload is idempotent: closed is sent once', async () => {
      const sent: string[] = []
      const bus: FrameBus = {
        transport: 'none',
        send: (m) => sent.push(m.type),
        subscribe: () => () => {},
        close: vi.fn(),
      }
      const view = createDetachedView({
        bus,
        panels: () => [demoPanel({ text: 'x' })],
        windowId: 'w',
        view: { contribution: 'demo.terminal', instanceKey: 'main' },
        params: {},
        closeWindow: vi.fn(),
      })
      view.unload()
      view.unload()
      expect(sent).toEqual(['closed'])
      expect(bus.close).toHaveBeenCalledTimes(1)
    })

    test('dock sends dock then releases the bus, without a closed', () => {
      const sent: string[] = []
      const bus: FrameBus = {
        transport: 'none',
        send: (m) => sent.push(m.type),
        subscribe: () => () => {},
        close: vi.fn(),
      }
      const closeWindow = vi.fn()
      const view = createDetachedView({
        bus,
        panels: () => [demoPanel({ text: 'x' })],
        windowId: 'w',
        view: { contribution: 'demo.terminal', instanceKey: 'main' },
        params: {},
        closeWindow,
      })
      view.dock()
      view.unload()
      expect(sent).toEqual(['dock'])
      expect(bus.close).toHaveBeenCalledTimes(1)
      expect(closeWindow).toHaveBeenCalledTimes(1)
    })

    test('disposing the host stops listening and cancels ack timers', async () => {
      vi.useFakeTimers()
      const { host } = setup()
      await host.detach('demo.terminal')
      host.dispose()
      expect(vi.getTimerCount()).toBe(0)
    })

    test('disposing the host closes its bus', () => {
      const bus: FrameBus = {
        transport: 'none',
        send: vi.fn(),
        subscribe: () => () => {},
        close: vi.fn(),
      }
      const host = createViewHost({ bus, panels: () => [], openWindow: async () => 'created' })
      host.dispose()
      expect(bus.close).toHaveBeenCalledTimes(1)
    })
  })
})

// ── the real singletons: region, commands, keys, BroadcastChannel ───────────

describe('the region, the commands and a second context over BroadcastChannel', () => {
  test('registerPanel refuses detachable without serialize and restore', () => {
    expect(() =>
      registerModule({
        id: 'bad',
        title: 'Bad',
        contributes: {
          panels: [
            { id: 'bad.p', title: 'P', location: 'bottom', component: {}, detachable: true },
          ],
        },
      }),
    ).not.toThrow()
    // The module fails to load (it does not throw out of registerModule) and
    // no half-detachable panel is left registered.
    expect(useContributions().panels.some((p) => p.id === 'bad.p')).toBe(false)
  })

  test('a detached panel leaves the region on `detached` and returns on `dock`', async () => {
    const store = { text: 'one' }
    registerModule({
      id: 'demo',
      title: 'Demo',
      contributes: {
        panels: [
          demoPanel(store),
          { id: 'demo.problems', title: 'Problems', location: 'bottom', component: {}, order: 1 },
        ],
      },
    })
    const open = vi.spyOn(window, 'open').mockReturnValue({ focus() {} } as unknown as Window)
    const scope = effectScope()
    const region = scope.run(() => usePanelRegion(shallowRef(null)))!
    expect(region.panels.value.map((p) => p.id)).toEqual(['demo.terminal', 'demo.problems'])
    region.select('demo.terminal')

    useViewCommands()
    const keys = useContextKeys()
    scope.run(() => useViewDetachKey())
    expect(keys.get(VIEW_KEY_DETACHABLE)).toBe(true)
    region.select('demo.problems')
    await vi.waitFor(() => expect(keys.get(VIEW_KEY_DETACHABLE)).toBe(false))
    region.select('demo.terminal')
    await vi.waitFor(() => expect(keys.get(VIEW_KEY_DETACHABLE)).toBe(true))

    // A browser detach is a named window, not an overlay.
    await useViewHost().detach('demo.terminal')
    expect(open).toHaveBeenCalledTimes(1)
    const [url, name] = open.mock.calls[0]!
    expect(name).toBe('surface-view_demo_terminal_main')
    expect(String(url)).toContain('win=surface')
    expect(region.panels.value.map((p) => p.id)).toContain('demo.terminal')

    // The other window: a second bus over the real channel, as a second tab would be.
    const remoteBus = createFrameBus({ desktop: false })
    const remote = createDetachedView({
      bus: remoteBus,
      panels: () => useContributions().panels,
      windowId: 'surface-view_demo_terminal_main',
      view: { contribution: 'demo.terminal', instanceKey: 'main' },
      params: { text: 'one' },
      closeWindow: vi.fn(),
    })
    remote.reportPainted()
    await vi.waitFor(() => expect(region.panels.value.map((p) => p.id)).toEqual(['demo.problems']))
    expect(region.activeId.value).toBe('demo.problems')
    // Another tab is chosen while the panel is out; Move Back still shows the panel.
    region.select('demo.problems')

    store.text = 'edited elsewhere'
    remote.dock()
    await vi.waitFor(() =>
      expect(region.panels.value.map((p) => p.id)).toEqual(['demo.terminal', 'demo.problems']),
    )
    // `restore` ran in the main window with the detached window's serialized state.
    expect(store.text).toBe('edited elsewhere')
    expect(region.activeId.value).toBe('demo.terminal')
    scope.stop()
  })

  test('a panel detached from the left returns to the left on dock', async () => {
    const store = { text: 'one' }
    registerModule({
      id: 'demo',
      title: 'Demo',
      contributes: { panels: [demoPanel(store)] },
    })
    movePanel('demo.terminal', 'left')
    vi.spyOn(window, 'open').mockReturnValue({ focus() {} } as unknown as Window)
    const scope = effectScope()
    const left = scope.run(() => usePanelRegion(shallowRef(null), { location: 'left' }))!
    const bottom = scope.run(() => usePanelRegion(shallowRef(null)))!
    expect(left.panels.value.map((p) => p.id)).toEqual(['demo.terminal'])
    expect(bottom.panels.value).toEqual([])

    await useViewHost().detach('demo.terminal')
    const remote = createDetachedView({
      bus: createFrameBus({ desktop: false }),
      panels: () => useContributions().panels,
      windowId: 'surface-view_demo_terminal_main',
      view: { contribution: 'demo.terminal', instanceKey: 'main' },
      params: { text: 'one' },
      closeWindow: vi.fn(),
    })
    remote.reportPainted()
    await vi.waitFor(() => expect(left.panels.value).toEqual([]))
    // Detached, it is in no region, and the move is still remembered.
    expect(bottom.panels.value).toEqual([])

    remote.dock()
    await vi.waitFor(() => expect(left.panels.value.map((p) => p.id)).toEqual(['demo.terminal']))
    expect(bottom.panels.value).toEqual([])
    scope.stop()
  })

  test('the palette commands and the tab menu row are registered, once', () => {
    useViewCommands()
    useViewCommands()
    const ids = useContributions().commands.map((c) => c.id)
    for (const id of VIEW_COMMAND_IDS) expect(ids.filter((i) => i === id)).toHaveLength(1)
    const detach = useContributions().commands.find((c) => c.id === 'view.detach')!
    expect(detach.title).toBe('View: Move to New Window')
    expect(detach.when).toBe('viewDetachable')
    expect(useContributions().commands.find((c) => c.id === 'view.dock')!.when).toBe('viewDetached')

    registerModule({
      id: 'demo',
      title: 'Demo',
      contributes: { panels: [demoPanel({ text: '' })] },
    })
    // A bottom panel is offered the two other regions, not the one it is in.
    expect(contextMenuItemsFor('panel-tab', 'demo.terminal').map((i) => i.id)).toEqual([
      'view.detach',
      'view.moveToLeft',
      'view.moveToRight',
    ])
    expect(contextMenuItemsFor('panel-tab', 'no.such')).toEqual([])
  })

  test('the tab menu offers no detach or move outside the workbench window', () => {
    useViewCommands()
    registerModule({
      id: 'demo',
      title: 'Demo',
      contributes: { panels: [demoPanel({ text: '' })] },
    })
    const shellWindow = useShellWindow()
    const workbench = shellWindow.value
    try {
      shellWindow.value = {
        id: shellWindowId('focused', 'note-1'),
        mode: 'focused',
        item: 'note-1',
      }
      expect(contextMenuItemsFor('panel-tab', 'demo.terminal')).toEqual([])
      shellWindow.value = {
        id: shellWindowId('surface', 'shell.settings'),
        mode: 'surface',
        item: 'shell.settings',
      }
      expect(contextMenuItemsFor('panel-tab', 'demo.terminal')).toEqual([])
    } finally {
      shellWindow.value = workbench
    }
    expect(contextMenuItemsFor('panel-tab', 'demo.terminal').map((i) => i.id)).toContain(
      'view.detach',
    )
  })
})

// ── the detach-time measurement ─────────────────────────────────────────────

describe('detach time, deterministic (tests/metrics/detach-metrics.md)', () => {
  /**
   * `view.detach` to first paint with every real piece except the window: the
   * host, a real BroadcastChannel in each direction, serialize, restore and the
   * ack, with the "window" booted synchronously from the URL the host built.
   * This is the protocol's own cost; webview or browser window boot is
   * measured separately (the Playwright run) and is NOT in this number.
   *
   * The assertions are correctness (every run acknowledged, state intact), never
   * timing, so the suite is not flaky on a loaded machine. Set
   * `DETACH_METRICS_OUT=<path>` to write the samples.
   */
  test('measures the protocol over a real channel', async () => {
    const RUNS = 100
    const samples: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const store = { text: `run ${run}` }
      const detachedStore = { text: '' }
      const mainBus = createFrameBus({ desktop: false })
      const windowBus = createFrameBus({ desktop: false })
      let acked!: () => void
      const ack = new Promise<void>((resolve) => (acked = resolve))
      const host = createViewHost({
        bus: mainBus,
        panels: () => [demoPanel(store)],
        onMeasurement: () => acked(),
        now: () => performance.timeOrigin + performance.now(),
        openWindow: async (options) => {
          const url = new URL(options.url, 'http://x')
          const view = createDetachedView({
            bus: windowBus,
            panels: () => [demoPanel(detachedStore)],
            windowId: options.id,
            view: parseViewItem(url.searchParams.get('item')!)!,
            params: parseViewState(url.searchParams.get(VIEW_QUERY.state) ?? undefined),
            closeWindow: () => {},
            now: () => performance.timeOrigin + performance.now(),
          })
          view.restore()
          view.reportPainted()
          return 'created'
        },
      })
      await host.detach('demo.terminal')
      await ack
      expect(host.isHidden('demo.terminal')).toBe(true)
      expect(detachedStore.text).toBe(`run ${run}`)
      samples.push(host.measurements[0]!.ms)
      host.dispose()
      mainBus.close()
      windowBus.close()
    }
    expect(samples).toHaveLength(RUNS)
    const sorted = [...samples].sort((a, b) => a - b)
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!
    const summary = { runs: RUNS, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) }
    if (process.env.DETACH_METRICS_OUT) {
      writeFileSync(process.env.DETACH_METRICS_OUT, JSON.stringify({ summary, samples }, null, 2))
    }
    console.info('[detach-metrics]', JSON.stringify(summary))
  })
})
