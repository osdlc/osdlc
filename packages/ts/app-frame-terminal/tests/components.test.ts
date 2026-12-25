/**
 * The layer's components mounted for real: `<TerminalLayoutNode>` and
 * `<TerminalPanel>` over the real client and controller. Only `<TerminalView>`
 * (its xterm view cannot draw under jsdom), the module runtime and the host
 * connection are fakes (`./fakeTerminalView.ts`).
 */
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@osdlc/terminal-vue/view', async () => ({
  TerminalView: (await import('./fakeTerminalView.ts')).FakeTerminalView,
}))
vi.mock('@osdlc/terminal-vue/module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@osdlc/terminal-vue/module')>()),
  useTerminalRuntime: () => currentRuntime(),
}))

import TerminalLayoutNode from '../app/components/TerminalLayoutNode.vue'
import TerminalPanel from '../app/components/TerminalPanel.vue'
import {
  DEFAULT_SETTINGS,
  createSettingsStore,
  layout,
  type AttachHandlers,
  type SessionInfo,
  type TerminalTransport,
  type TransportAttachment,
} from '@osdlc/terminal-vue/core'
import { createTerminalController, tabInstanceKey } from '@osdlc/terminal-vue/module'
import { currentRuntime, setTerminalRuntime, views } from './fakeTerminalView.ts'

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

/** A host whose attaches the test can hold, and whose attachments record input. */
function fakeHost() {
  const attachments: Array<{
    sessionId: string
    handlers: AttachHandlers
    writes: string[]
    detached: boolean
  }> = []
  let hold: Promise<void> | undefined
  let n = 0
  const transport: TerminalTransport = {
    profiles: async () => [{ id: 'sh', path: '/bin/sh' }],
    spawn: async () => info(`s${++n}`),
    list: async () => [],
    kill: async () => {},
    async attach(sessionId, handlers) {
      const rec = { sessionId, handlers, writes: [] as string[], detached: false }
      attachments.push(rec)
      if (hold) await hold
      const a: TransportAttachment = {
        reply: { attachmentId: attachments.length, seq: 0, cols: 80, rows: 24, exit: null },
        snapshot: new Uint8Array(0),
        write: (d) => void rec.writes.push(new TextDecoder().decode(d)),
        resize() {},
        ack() {},
        focus: async () => {},
        detach: async () => void (rec.detached = true),
      }
      return a
    },
  }
  return {
    transport,
    attachments,
    /** Hold every attach from now until the returned release is called. */
    holdAttaches() {
      let release!: () => void
      hold = new Promise((r) => (release = r))
      return () => {
        hold = undefined
        release()
      }
    },
  }
}

/** Poll until `check` stops throwing; fail naming `what` if it never does. */
async function until(what: string, check: () => void, ms = 1000) {
  const end = Date.now() + ms
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (Date.now() > end) throw new Error(`never: ${what}`, { cause: error })
      await new Promise((r) => setTimeout(r, 5))
    }
  }
}

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  views.length = 0
  setTerminalRuntime(undefined)
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function mountRender(render: () => ReturnType<typeof h>) {
  const el = document.createElement('div')
  document.body.append(el)
  app = createApp({ render })
  app.mount(el)
  return el
}

describe('TerminalLayoutNode', () => {
  function mountNode(node: layout.LayoutNode, host = fakeHost(), settingsValue = DEFAULT_SETTINGS) {
    const settings = createSettingsStore()
    const controller = createTerminalController({
      transport: host.transport,
      settings,
      windowKey: 'w',
      reveal() {},
      attachTimeoutMs: 50,
    })
    const props = reactive({ node })
    mountRender(() =>
      h(TerminalLayoutNode, {
        node: props.node,
        controller,
        settings: settingsValue,
        tabActive: true,
        activeLeaf: 'la',
        showHud: false,
        keyHandler: () => true,
      }),
    )
    return { host, controller, props }
  }
  const leafA: layout.LayoutNode = { kind: 'leaf', id: 'la', sessionId: 'A' }

  it('hands the link activation setting to its view', () => {
    mountNode(leafA, fakeHost(), { ...DEFAULT_SETTINGS, linkActivation: 'click' })
    expect(views[0]!.opts.linkActivation).toBe('click')
  })

  it('a closed connection unregisters its client, so sendText does not write into it', async () => {
    const { host, controller } = mountNode(leafA)
    await until('A attached', () => expect(host.attachments).toHaveLength(1))
    await controller.service.sendText('A', 'one')
    expect(host.attachments[0]!.writes).toEqual(['one'])
    host.attachments[0]!.handlers.onClose?.()
    await expect(controller.service.sendText('A', 'two')).rejects.toThrow(/not attached/)
  })

  it('splitting a leaf hands sendText the new attachment, not the detached one', async () => {
    const { host, controller, props } = mountNode(leafA)
    await until('A attached', () => expect(host.attachments).toHaveLength(1))
    await controller.service.sendText('A', 'x') // registered
    const release = host.holdAttaches()
    props.node = {
      kind: 'split',
      dir: 'right',
      children: [leafA, { kind: 'leaf', id: 'lb', sessionId: 'B' }],
    }
    await until('A and B reattaching', () => expect(host.attachments).toHaveLength(3))
    const sent = controller.service.sendText('A', 'make', { execute: true })
    release()
    await sent
    const a = host.attachments.find((r, i) => i > 0 && r.sessionId === 'A')!
    expect(a.writes).toEqual(['make\r'])
  })
})

describe('TerminalPanel', () => {
  function mountPanel(hidden: () => string[] = () => [], startCwd?: string) {
    const menus: Array<{ tabId: string; x: number; y: number }> = []
    const host = fakeHost()
    const controller = createTerminalController({
      transport: host.transport,
      settings: createSettingsStore(),
      windowKey: 'w',
      reveal() {},
    })
    setTerminalRuntime({
      controller,
      keyHandler: () => true,
      startIn: () => (startCwd ? { cwd: startCwd } : {}),
      splitIn: () => ({ cwd: '/split' }),
      detach: {
        canDetachTab: () => false,
        detachTab() {},
        isTabHidden: (id) => hidden().includes(id),
      },
      moveTab: (from, to) => controller.moveTab(from, to),
      openTabMenu: (tabId, x, y) => menus.push({ tabId, x, y }),
    })
    mountRender(() => h(TerminalPanel))
    return { host, controller, menus }
  }

  it('the buttons pass the start and split directories to open and split', async () => {
    const { controller } = mountPanel(() => [], '/srv')
    const open = vi.spyOn(controller, 'open')
    const split = vi.spyOn(controller, 'split')
    const click = async (id: string) => {
      document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click()
      await nextTick()
    }
    await click('terminal-empty-new')
    await until('first tab', () => expect(controller.layout().tabs).toHaveLength(1))
    await click('terminal-new')
    await click('terminal-split-right')
    await click('terminal-split-down')
    expect(open.mock.calls).toEqual([[{ cwd: '/srv' }], [{ cwd: '/srv' }]])
    expect(split.mock.calls).toEqual([
      ['right', { cwd: '/split' }],
      ['down', { cwd: '/split' }],
    ])
  })

  it('focuses the tab switched to once its body is displayed', async () => {
    const { controller } = mountPanel()
    await controller.open()
    await controller.open()
    await until('both views', () => expect(views).toHaveLength(2))
    const [a] = controller.layout().tabs
    const vA = views[0]!
    vA.focusedShown.length = 0
    controller.activateTab(a!.id)
    await until('A focused', () => expect(vA.focusedShown.length).toBeGreaterThan(0))
    expect(vA.focusedShown).toEqual([true])
  })

  it('a tab change the user did not make here leaves focus outside the panel alone', async () => {
    const { controller } = mountPanel()
    await controller.open()
    await controller.open()
    await until('both views', () => expect(views).toHaveLength(2))
    const [a] = controller.layout().tabs
    const editor = document.createElement('input')
    document.body.append(editor)
    editor.focus()
    const vA = views[0]!
    vA.focusedShown.length = 0
    // A redock (adopt) or the panel's own fallback moves the active tab.
    controller.activateTab(a!.id)
    await new Promise((r) => setTimeout(r, 20))
    expect(vA.focusedShown).toEqual([])
  })

  it('service.focus on another tab focuses it once shown, from outside the panel too', async () => {
    const { controller } = mountPanel()
    await controller.open()
    await controller.open()
    await until('both views', () => expect(views).toHaveLength(2))
    // Resolves once each terminal's client is registered.
    await controller.service.sendText('s1', '')
    await controller.service.sendText('s2', '')
    const editor = document.createElement('input')
    document.body.append(editor)
    editor.focus()
    const vA = views[0]!
    vA.focusedShown.length = 0
    controller.service.focus('s1')
    await until('A focused while shown', () => expect(vA.focusedShown).toContain(true))
  })

  it('a session brought back from the background takes focus, from outside the panel too', async () => {
    const { host, controller } = mountPanel()
    await controller.open()
    await until('attached', () => expect(controller.wasAttached('s1')).toBe(true))
    const tab = controller.layout().tabs[0]!
    const key = tabInstanceKey(tab.id)
    await controller.discard(key, controller.serializeInstance(key), 'background')
    await until('the tab gone', () => expect(controller.layout().tabs).toHaveLength(0))
    const editor = document.createElement('input')
    document.body.append(editor)
    editor.focus()
    const before = views.length
    const attached = host.attachments.length
    vi.spyOn(host.transport, 'list').mockResolvedValue([info('s1')])
    await controller.reattach('s1')
    await until('attached again', () => expect(host.attachments).toHaveLength(attached + 1))
    await until('focused', () =>
      expect(views.slice(before).flatMap((v) => v.focusedShown)).toContain(true),
    )
  })

  it('a session split off in a detached window does not take focus when it moves back', async () => {
    const { host, controller } = mountPanel()
    await controller.open()
    await until('attached', () => expect(controller.wasAttached('s1')).toBe(true))
    vi.spyOn(host.transport, 'list').mockResolvedValue([info('s1'), info('s2')])
    // What the detached window hands back: s1 and s2 side by side, s2 focused.
    const other = createTerminalController({
      transport: { ...host.transport, spawn: async () => info('s2') },
      settings: createSettingsStore(),
      windowKey: 'detached',
      detached: true,
      reveal() {},
    })
    other.adopt(controller.serializeInstance('main'), 'main')
    await other.split('right')
    const editor = document.createElement('input')
    document.body.append(editor)
    editor.focus()
    const before = views.length
    const attached = host.attachments.length
    controller.adopt(other.serializeInstance('main'), 'main')
    await until('both attached', () => expect(host.attachments).toHaveLength(attached + 2))
    await new Promise((r) => setTimeout(r, 20))
    expect(views.slice(before).flatMap((v) => v.focusedShown)).toEqual([])
    other.dispose()
  })

  describe('a shell that exits', () => {
    const exit = (
      host: ReturnType<typeof fakeHost>,
      sessionId: string,
      code: number | null,
      signal: string | null = null,
    ) => {
      const at = host.attachments.findLast((a) => a.sessionId === sessionId)!
      at.handlers.onFrame({ seq: 0n, body: { type: 'Exit', code, signal } })
    }

    it('cleanly leaves its split, and does not take focus from outside the panel', async () => {
      const { host, controller } = mountPanel()
      await controller.open()
      await controller.split('right')
      await until('both attached', () => {
        expect(controller.wasAttached('s1')).toBe(true)
        expect(controller.wasAttached('s2')).toBe(true)
      })
      const editor = document.createElement('input')
      document.body.append(editor)
      editor.focus()
      const before = views.length
      const attached = host.attachments.length
      exit(host, 's2', 0)
      await until('s1 redrawn alone', () => expect(host.attachments).toHaveLength(attached + 1))
      await new Promise((r) => setTimeout(r, 20))
      expect(document.querySelectorAll('[data-testid="terminal-leaf"]')).toHaveLength(1)
      expect(views.slice(before).flatMap((v) => v.focusedShown)).toEqual([])
      exit(host, 's1', 0)
      await until('the empty panel', () =>
        expect(document.querySelector('[data-testid="terminal-empty-new"]')).not.toBeNull(),
      )
    })

    it.each([
      [3, null, '[exited with code 3]'],
      [null, 'Killed', '[ended by Killed]'],
      [null, null, '[exited with code unknown]'],
    ])('with code %s and signal %s stays and says %s', async (code, signal, line) => {
      const { host, controller } = mountPanel()
      await controller.open()
      await until('attached', () => expect(controller.wasAttached('s1')).toBe(true))
      exit(host, 's1', code, signal)
      await until('the notice', () => expect(views[0]!.written.join('')).toContain(line))
      expect(controller.layout().tabs).toHaveLength(1)
    })

    it('writes nothing to a view that went while the host was asked', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { host, controller } = mountPanel()
      await controller.open()
      await until('attached', () => expect(controller.wasAttached('s1')).toBe(true))
      let fail!: (e: Error) => void
      const asked = new Promise<void>((_, reject) => (fail = reject))
      vi.spyOn(host.transport, 'kill').mockReturnValue(asked)
      const first = views[0]!
      exit(host, 's1', 0)
      await controller.split('right')
      await until('redrawn', () => expect(host.attachments).toHaveLength(3))
      fail(new Error('down'))
      await new Promise((r) => setTimeout(r, 20))
      expect(first.written.join('')).not.toContain('exited')
    })
  })

  describe('the tab strip', () => {
    const tabEl = (i: number) =>
      document.querySelector<HTMLElement>(`[data-testid="terminal-tab-${i}"]`)!.parentElement!
    const order = (c: ReturnType<typeof mountPanel>['controller']) =>
      c.layout().tabs.map((t) => (t.root.kind === 'leaf' ? t.root.sessionId : ''))

    it('the close button and a middle click close a tab, and its right neighbour takes over', async () => {
      const { controller } = mountPanel()
      await controller.open()
      await controller.open()
      await controller.open()
      controller.activateTab(controller.layout().tabs[0]!.id)
      await nextTick()
      document.querySelector<HTMLButtonElement>('[data-testid="terminal-tab-close-0"]')!.click()
      await until('s1 closed', () => expect(order(controller)).toEqual(['s2', 's3']))
      expect(layout.activeLeaf(controller.layout())?.sessionId).toBe('s2')
      await nextTick()
      tabEl(1).dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }))
      await until('s3 closed', () => expect(order(controller)).toEqual(['s2']))
      expect(controller.canReopen()).toBe(true)
    })

    it('a right click opens the tab menu for that tab', async () => {
      const { controller, menus } = mountPanel()
      await controller.open()
      await nextTick()
      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 4,
        clientY: 9,
      })
      tabEl(0).dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(menus).toEqual([{ tabId: controller.layout().tabs[0]!.id, x: 4, y: 9 }])
    })

    it('moving a tab leaves the focused terminal focused', async () => {
      const { controller } = mountPanel()
      await controller.open()
      await controller.open()
      await until('both views', () => expect(views).toHaveLength(2))
      controller.activateTab(controller.layout().tabs[1]!.id)
      await nextTick()
      const textarea = views[1]!.el.querySelector('textarea')!
      textarea.focus()
      controller.moveTab(1, 0)
      await nextTick()
      expect(order(controller)).toEqual(['s2', 's1'])
      expect(document.activeElement).toBe(textarea)
    })

    it('dragging a tab onto another moves it there', async () => {
      const { controller } = mountPanel()
      await controller.open()
      await controller.open()
      await controller.open()
      await nextTick()
      const drag = (type: string, el: HTMLElement) => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.assign(event, { dataTransfer: { setData() {}, effectAllowed: '' } })
        el.dispatchEvent(event)
      }
      drag('dragstart', tabEl(0))
      drag('dragover', tabEl(2))
      drag('drop', tabEl(2))
      expect(order(controller)).toEqual(['s2', 's3', 's1'])
    })
  })

  it('moves the active tab off a tab drawn in another window', async () => {
    let hidden: string[] = []
    const { controller } = mountPanel(() => hidden)
    await controller.open()
    await controller.open()
    const [a, b] = controller.layout().tabs
    hidden = [a!.id]
    controller.activateTab(b!.id)
    await nextTick()
    // Focus Next (or a service caller) lands on the hidden tab; the panel still shows B.
    controller.activateTab(a!.id)
    await until('the active tab is back on B', () =>
      expect(controller.layout().activeTab).toBe(b!.id),
    )
    expect(layout.activeLeaf(controller.layout())?.sessionId).toBe('s2')
  })
})
