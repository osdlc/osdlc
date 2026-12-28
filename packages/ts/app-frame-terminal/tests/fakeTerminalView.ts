/**
 * Stand-ins for the parts of `@osdlc/terminal-vue` the layer's components sit
 * on: an xterm view that cannot draw under jsdom, a `<TerminalView>` that
 * drives a real `TerminalClient` into it, and the module runtime a mounted
 * panel reads. Suites install them with `vi.mock` against the package's
 * public entries.
 */
import { defineComponent, h, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import {
  TerminalClient,
  type ExitInfo,
  type TerminalTransport,
  type TerminalViewOptions,
} from '@osdlc/terminal-vue/core'
import type { useTerminalRuntime } from '@osdlc/terminal-vue/module'

export type TerminalRuntime = ReturnType<typeof useTerminalRuntime>

/** Every fake xterm view a mounted `<FakeTerminalView>` created, in order. */
export const views: Array<ReturnType<typeof fakeView>> = []

let runtime: TerminalRuntime | undefined

/** What `useTerminalRuntime()` returns while a suite has set one. */
export function setTerminalRuntime(next: TerminalRuntime | undefined): void {
  runtime = next
}

export function currentRuntime(): TerminalRuntime {
  if (!runtime) throw new Error('the terminal module is not running')
  return runtime
}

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
      reset() {},
      hasSelection: () => false,
    },
    write(data: Uint8Array, done: () => void) {
      v.written.push(new TextDecoder().decode(data))
      done()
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
    setTheme() {},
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

/**
 * `<TerminalView>` over the fake view: the same wiring as the real component
 * (a client attached to the transport, input and resizes passed on, `ready`
 * once attached) and the same exposed `view` and `client`.
 */
export const FakeTerminalView = defineComponent({
  name: 'FakeTerminalView',
  props: {
    transport: { type: Object as () => TerminalTransport, required: true },
    sessionId: { type: String, required: true },
    visible: { type: Boolean, default: true },
    keyHandler: { type: Function, default: undefined },
    gpu: { type: Boolean, default: true },
    fontSize: { type: Number, default: 13 },
    fontFamily: { type: String, default: undefined },
    scrollback: { type: Number, default: 10_000 },
    cursorBlink: { type: Boolean, default: true },
    macOptionIsMeta: { type: Boolean, default: false },
    linkActivation: { type: String, default: 'modClick' },
    showHud: { type: Boolean, default: false },
    instrument: { type: Boolean, default: false },
  },
  emits: ['ready', 'exit', 'title', 'cwd', 'error', 'focus'],
  setup(props, { emit, expose }) {
    const host = shallowRef<HTMLElement>()
    const view = shallowRef<ReturnType<typeof fakeView>>()
    const client = shallowRef<TerminalClient>()
    let generation = 0
    async function attach(sessionId: string) {
      const v = view.value
      if (!v) return
      const mine = generation
      const c = new TerminalClient({
        transport: props.transport,
        sessionId,
        sink: Object.assign(v, { exited: (info: ExitInfo) => emit('exit', info) }) as never,
        onClose: () => {
          if (mine === generation) emit('error', new Error('the terminal connection closed'))
        },
      })
      client.value = c
      try {
        const reply = await c.attach()
        if (mine !== generation) return void c.detach()
        emit('ready', reply)
      } catch (error) {
        if (mine === generation) emit('error', error)
      }
    }
    onMounted(() => {
      const v = fakeView(host.value!, {
        fontSize: props.fontSize,
        scrollback: props.scrollback,
        cursorBlink: props.cursorBlink,
        macOptionIsMeta: props.macOptionIsMeta,
        linkActivation: props.linkActivation,
        gpu: props.gpu,
      } as TerminalViewOptions)
      views.push(v)
      view.value = v
      v.onData((data) => client.value?.input(data))
      v.onBinary((data) => client.value?.input(data))
      v.term.textarea.addEventListener('focus', () => {
        void client.value?.focus()
        emit('focus', true)
      })
      v.term.textarea.addEventListener('blur', () => emit('focus', false))
      void attach(props.sessionId)
    })
    watch(
      () => props.sessionId,
      async (id) => {
        const mine = ++generation
        const old = client.value
        client.value = undefined
        await old?.detach()
        if (mine !== generation) return
        view.value?.term.reset()
        await attach(id)
      },
    )
    onBeforeUnmount(() => {
      generation += 1
      void client.value?.detach()
      view.value?.dispose()
    })
    expose({ view, client })
    return () => h('div', { ref: host, class: 'terminal-view' })
  },
})
