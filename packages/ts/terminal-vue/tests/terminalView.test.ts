/**
 * `<TerminalView>`'s live settings: a change to a prop reaches the view that is
 * already open. xterm cannot draw under jsdom, so the view is a fake.
 */
import { createApp, h, reactive, type Component } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalTransport, TerminalViewOptions } from '../src/core/index.ts'

const created: {
  opts: TerminalViewOptions
  setOption: ReturnType<typeof vi.fn>
  setVisible: ReturnType<typeof vi.fn>
}[] = []
// A test holds the xterm load with `gate`, or fails it with `fail`.
const load = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  fail: undefined as Error | undefined,
}))

vi.mock('../src/core/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/index.ts')>()),
  createTerminalView: async (_el: HTMLElement, opts: TerminalViewOptions) => {
    await load.gate
    if (load.fail) throw load.fail
    const setOption = vi.fn()
    const setVisible = vi.fn()
    created.push({ opts, setOption, setVisible })
    return {
      term: { cols: 80, rows: 24, textarea: undefined, reset() {} },
      metrics: () => ({ renderer: 'dom', echoP95Ms: 0, meanParseMs: 0 }),
      onData: () => ({ dispose() {} }),
      onBinary: () => ({ dispose() {} }),
      onResize: () => ({ dispose() {} }),
      setOption,
      setVisible,
      setTheme() {},
      fit() {},
      write() {},
      dispose() {},
    }
  },
}))

const { default: TerminalView } = await import('../src/components/TerminalView.vue')

const transport: TerminalTransport = {
  profiles: async () => [],
  spawn: async () => {
    throw new Error('unused')
  },
  list: async () => [],
  kill: async () => {},
  // Never answers: these specs are about settings, not the session.
  attach: () => new Promise(() => {}),
}

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  unmount = undefined
  created.length = 0
  load.gate = undefined
  load.fail = undefined
})

async function mount(props: Record<string, unknown>, wait = true) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createApp({ render: () => h(TerminalView as Component, props) })
  app.mount(el)
  unmount = () => {
    app.unmount()
    el.remove()
  }
  // The view is created once xterm has loaded.
  if (wait) await vi.waitFor(() => expect(created).toHaveLength(1))
  return created[0]!
}

describe('TerminalView settings', () => {
  it('applies gpu and macOptionIsMeta to an open view when they change', async () => {
    const props = reactive({ transport, sessionId: 's1', gpu: true, macOptionIsMeta: false })
    const view = await mount(props)
    props.gpu = false
    props.macOptionIsMeta = true
    await vi.waitFor(() => {
      expect(view.setOption).toHaveBeenCalledWith('gpu', false)
      expect(view.setOption).toHaveBeenCalledWith('macOptionIsMeta', true)
    })
  })

  it('opens the view with linkActivation and applies a change to it', async () => {
    const props = reactive({ transport, sessionId: 's1', linkActivation: 'modClick' })
    const view = await mount(props)
    expect(view.opts.linkActivation).toBe('modClick')
    props.linkActivation = 'click'
    await vi.waitFor(() => expect(view.setOption).toHaveBeenCalledWith('linkActivation', 'click'))
  })

  it('applies props that changed while xterm was loading', async () => {
    let release!: () => void
    load.gate = new Promise((r) => (release = r))
    const props = reactive({ transport, sessionId: 's1', visible: true, fontSize: 13 })
    await mount(props, false)
    props.visible = false
    props.fontSize = 20
    release()
    await vi.waitFor(() => expect(created).toHaveLength(1))
    const view = created[0]!
    await vi.waitFor(() => expect(view.setVisible).toHaveBeenCalledWith(false))
    expect(view.setOption).toHaveBeenCalledWith('fontSize', 20)
  })

  it('emits error when xterm fails to load', async () => {
    load.fail = new Error('import failed')
    const errors: unknown[] = []
    await mount({ transport, sessionId: 's1', onError: (e: unknown) => errors.push(e) }, false)
    await vi.waitFor(() => expect(errors).toEqual([load.fail]))
    expect(created).toHaveLength(0)
  })
})
