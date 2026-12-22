// `<TerminalView>` draws one session and attaches to it through a `TerminalTransport`.
import { TerminalView } from '@osdlc/terminal-vue/view'
import type { TerminalTransport } from '@osdlc/terminal-vue/core'
import { createApp, h } from 'vue'
import { beforeAll, expect, test } from 'vitest'

// xterm reads `matchMedia` and the view observes its size; jsdom has neither.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as unknown as typeof window.matchMedia
})

test('the view mounts and attaches to its session', async () => {
  const attached: string[] = []
  const transport: TerminalTransport = {
    profiles: async () => [],
    spawn: async () => {
      throw new Error('not used')
    },
    list: async () => [],
    kill: async () => {},
    async attach(id) {
      attached.push(id)
      return {
        reply: { attachmentId: 1, seq: 0, cols: 80, rows: 24, exit: null },
        snapshot: new Uint8Array(0),
        write() {},
        resize() {},
        ack() {},
        focus: async () => {},
        detach: async () => {},
      }
    },
  }
  const el = document.createElement('div')
  document.body.append(el)
  const app = createApp({
    render: () => h(TerminalView, { transport, sessionId: 's1', gpu: false }),
  })
  app.mount(el)
  try {
    await expect.poll(() => attached).toEqual(['s1'])
    expect(el.querySelector('.terminal-view')).not.toBeNull()
  } finally {
    app.unmount()
    el.remove()
  }
})
