/**
 * `<TerminalView>` mounted for real over the real client. Only the xterm view
 * (it cannot draw under jsdom) and the host connection are fakes.
 */
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  views: [] as Array<ReturnType<typeof import('./components.test.ts').fakeView>>,
  /** Holds the creation of a view, as loading xterm does. */
  gate: undefined as Promise<void> | undefined,
}))

vi.mock('../src/core/view.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/view.ts')>()),
  createTerminalView: async (
    el: HTMLElement,
    opts: import('../src/core/view.ts').TerminalViewOptions,
  ) => {
    if (fake.gate) await fake.gate
    const v = fakeView(el, opts)
    fake.views.push(v)
    return v
  },
}))

import TerminalView from '../src/components/TerminalView.vue'
import { DEFAULT_FONT_FAMILY, type TerminalViewOptions } from '../src/core/view.ts'
import { DEFAULT_SETTINGS } from '../src/core/settings.ts'
import type {
  AttachHandlers,
  SessionInfo,
  TerminalTransport,
  TransportAttachment,
} from '../src/core/transport.ts'

/** A stand-in for the xterm view: records what the component asks of it. */
export function fakeView(el: HTMLElement, opts: TerminalViewOptions) {
  const listeners = {
    data: [] as ((d: string) => void)[],
    binary: [] as ((d: Uint8Array) => void)[],
  }
  const textarea = document.createElement('textarea')
  el.append(textarea)
  const v = {
    el,
    opts,
    written: [] as string[],
    options: [] as [string, unknown][],
    gpu: [] as boolean[],
    /** For each focus: whether every ancestor of the view was displayed then. */
    focusedShown: [] as boolean[],
    disposed: false,
    term: {
      cols: 80,
      rows: 24,
      options: {} as Record<string, unknown>,
      textarea,
      reset() {
        v.written.push('<reset>')
      },
      hasSelection: () => false,
    },
    /** Set to queue writes, as a busy parser does; `drain` parses them. */
    queue: undefined as (() => void)[] | undefined,
    drain: () => v.queue?.splice(0).forEach((parsed) => parsed()),
    write(data: Uint8Array, done: () => void) {
      v.written.push(new TextDecoder().decode(data))
      if (v.queue) v.queue.push(done)
      else done()
    },
    resized() {},
    holdFit() {},
    claimSize() {},
    onData: (l: (d: string) => void) => (listeners.data.push(l), { dispose() {} }),
    onBinary: (l: (d: Uint8Array) => void) => (listeners.binary.push(l), { dispose() {} }),
    onResize: () => ({ dispose() {} }),
    fit() {},
    focus() {
      let shown = true
      for (let n: HTMLElement | null = el; n; n = n.parentElement)
        if (n.style.display === 'none') shown = false
      v.focusedShown.push(shown)
    },
    themes: 0,
    setTheme() {
      v.themes += 1
    },
    setOption(key: string, value: unknown) {
      v.options.push([key, value])
      v.term.options[key] = value
    },
    setVisible() {},
    setGpu(on: boolean) {
      v.gpu.push(on)
    },
    metrics: () => ({ renderer: 'dom', echoP95Ms: 0, meanParseMs: 0 }),
    dispose() {
      v.disposed = true
    },
    /** Test side: xterm produced input. */
    type: (d: string) => listeners.data.forEach((l) => l(d)),
    binary: (d: Uint8Array) => listeners.binary.forEach((l) => l(d)),
  }
  return v
}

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
    focuses: number
    detached: boolean
  }> = []
  let focusFails = false
  let hold: Promise<void> | undefined
  let n = 0
  const transport: TerminalTransport = {
    profiles: async () => [{ id: 'sh', path: '/bin/sh' }],
    spawn: async () => info(`s${++n}`),
    list: async () => [],
    kill: async () => {},
    async attach(sessionId, handlers) {
      const rec = { sessionId, handlers, writes: [] as string[], focuses: 0, detached: false }
      attachments.push(rec)
      if (hold) await hold
      const a: TransportAttachment = {
        reply: { attachmentId: attachments.length, seq: 0, cols: 80, rows: 24, exit: null },
        snapshot: new Uint8Array(0),
        write: (d) => void rec.writes.push(new TextDecoder().decode(d)),
        resize() {},
        ack() {},
        async focus() {
          rec.focuses += 1
          if (focusFails) throw new Error(`no session ${sessionId}`)
        },
        detach: async () => void (rec.detached = true),
      }
      return a
    },
  }
  return {
    transport,
    attachments,
    failFocus: () => void (focusFails = true),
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
  fake.views.length = 0
  fake.gate = undefined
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

describe('TerminalView', () => {
  async function mountView(extra: Record<string, unknown> = {}) {
    const host = fakeHost()
    const props = reactive<Record<string, unknown>>({
      transport: host.transport,
      sessionId: 's1',
      ...extra,
    })
    const events: unknown[] = []
    // `props` is loose on purpose (each spec sets what it changes), so cast it.
    mountRender(() =>
      h(TerminalView, { ...props, onError: (e: unknown) => void events.push(e) } as never),
    )
    // The view is created once xterm has loaded.
    await until('the view was created', () => expect(fake.views).toHaveLength(1))
    return { host, props, events }
  }
  const attached = (host: ReturnType<typeof fakeHost>) =>
    until('the view attached', () => expect(host.attachments).toHaveLength(1))

  it('sends binary input (X10 mouse reports) to the PTY as raw bytes', async () => {
    const { host } = await mountView()
    await attached(host)
    await nextTick()
    fake.views[0]!.binary(new Uint8Array([0x1b, 0x5b, 0x4d, 0x20, 0x25, 0x23]))
    expect(host.attachments[0]!.writes).toEqual(['\x1b[M %#'])
  })

  it('applies the GPU and Option-is-Meta settings to an open terminal', async () => {
    const { props } = await mountView()
    props.macOptionIsMeta = true
    props.gpu = false
    await nextTick()
    const v = fake.views[0]!
    expect(v.term.options.macOptionIsMeta).toBe(true)
    expect(v.options).toContainEqual(['gpu', false])
  })

  it('returns an open terminal to the default font when the family is cleared', async () => {
    const { props } = await mountView()
    props.fontFamily = 'Courier New'
    await nextTick()
    props.fontFamily = ''
    await nextTick()
    expect(fake.views[0]!.options.filter(([k]) => k === 'fontFamily')).toEqual([
      ['fontFamily', 'Courier New'],
      ['fontFamily', DEFAULT_FONT_FAMILY],
    ])
  })

  it('hands its link activation to the view, and updates it live', async () => {
    const { props } = await mountView({ linkActivation: 'modClick' })
    expect(fake.views[0]!.opts.linkActivation).toBe('modClick')
    props.linkActivation = 'click'
    await nextTick()
    expect(fake.views[0]!.options.filter(([k]) => k === 'linkActivation')).toEqual([
      ['linkActivation', 'click'],
    ])
  })

  it('opens a link only on a mod-click by default, as the setting does', async () => {
    await mountView()
    expect(fake.views[0]!.opts.linkActivation).toBe('modClick')
    expect(DEFAULT_SETTINGS.linkActivation).toBe('modClick')
  })

  it('clears the old session in the write queue, after the output still queued there', async () => {
    const { host, props } = await mountView()
    await attached(host)
    await nextTick()
    const v = fake.views[0]!
    v.write(new TextEncoder().encode('old output'), () => {})
    props.sessionId = 's2'
    await until('the new session attached', () => expect(host.attachments).toHaveLength(2))
    // `term.reset()` would run before xterm parses 'old output', and leave it on screen.
    expect(v.written).toEqual(['old output', '\x1bc'])
    // ESC c keeps colours (OSC 4, 10, 11), the cursor blink and the newline mode the old output set.
    expect(v.themes).toBe(1)
    expect(v.options).toEqual([['cursorBlink', true]])
    expect(v.term.options.convertEol).toBe(false)
  })

  it('types no answer to a query in the old output into the new session', async () => {
    const { host, props } = await mountView()
    await attached(host)
    await nextTick()
    const v = fake.views[0]!
    v.queue = []
    // The old session asked for the cursor position; xterm answers as it parses that.
    v.write(new TextEncoder().encode('\x1b[6n'), () => v.type('\x1b[1;1R'))
    props.sessionId = 's2'
    await new Promise((r) => setTimeout(r, 10))
    v.drain()
    v.queue = undefined
    await until('the new session attached', () => expect(host.attachments).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 10))
    expect(host.attachments.map((a) => a.writes)).toEqual([[], []])
    v.type('ls')
    expect(host.attachments[1]!.writes).toEqual(['ls'])
  })

  it('attaches only the last of several sessions named while the old output is parsed', async () => {
    const { host, props } = await mountView()
    await attached(host)
    await nextTick()
    const v = fake.views[0]!
    v.queue = []
    for (const id of ['s2', 's3']) {
      props.sessionId = id
      await new Promise((r) => setTimeout(r, 5))
    }
    v.drain()
    v.queue = undefined
    await until('the last session attached', () => expect(host.attachments).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 10))
    expect(host.attachments.map((a) => a.sessionId)).toEqual(['s1', 's3'])
  })

  it('attaches once when the session changes as xterm finishes loading', async () => {
    let release!: () => void
    fake.gate = new Promise((r) => (release = r))
    const host = fakeHost()
    const props = reactive({ transport: host.transport, sessionId: 's1' })
    mountRender(() => h(TerminalView, props))
    await nextTick()
    release()
    props.sessionId = 's2'
    await until('the view attached', () => expect(host.attachments.length).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 10))
    expect(host.attachments.map((a) => a.sessionId)).toEqual(['s2'])
  })

  it('tells the host of a focus that came before the attach, and after a session switch', async () => {
    const mounted = fakeHost()
    const release = mounted.holdAttaches()
    const props = reactive({ transport: mounted.transport, sessionId: 's1' })
    mountRender(() => h(TerminalView, props))
    await until('the attach started', () => expect(mounted.attachments).toHaveLength(1))
    fake.views[0]!.term.textarea.focus()
    release()
    await until('s1 got the focus', () => expect(mounted.attachments[0]!.focuses).toBe(1))
    props.sessionId = 's2'
    await until('s2 got the focus', () => expect(mounted.attachments[1]?.focuses).toBe(1))
  })

  it('takes no focus on attach in a window that is in the background', async () => {
    const mounted = fakeHost()
    const release = mounted.holdAttaches()
    mountRender(() => h(TerminalView, { transport: mounted.transport, sessionId: 's1' }))
    await until('the attach started', () => expect(mounted.attachments).toHaveLength(1))
    const { textarea } = fake.views[0]!.term
    textarea.focus()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    // A browser still matches `:focus` in a background window; jsdom does not.
    vi.spyOn(textarea, 'matches').mockReturnValue(true)
    release()
    await new Promise((r) => setTimeout(r, 10))
    expect(mounted.attachments[0]!.focuses).toBe(0)
  })

  it('takes no focus for a terminal that has none', async () => {
    document.body.appendChild(document.createElement('input')).focus()
    const { host } = await mountView()
    await attached(host)
    await new Promise((r) => setTimeout(r, 10))
    expect(document.hasFocus()).toBe(true)
    expect(host.attachments[0]!.focuses).toBe(0)
  })

  it('ignores a focus the host refuses, such as for a session that is gone', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const { host } = await mountView()
      await attached(host)
      await new Promise((r) => setTimeout(r, 10))
      host.failFocus()
      fake.views[0]!.term.textarea.focus()
      await new Promise((r) => setTimeout(r, 10))
      expect(host.attachments[0]!.focuses).toBe(1)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('says so in the terminal when the connection closes after attach', async () => {
    const { host, events } = await mountView()
    await attached(host)
    await nextTick()
    host.attachments[0]!.handlers.onClose?.()
    expect(events).toHaveLength(1)
    expect(fake.views[0]!.written.join('')).toContain('connection closed')
  })
})
