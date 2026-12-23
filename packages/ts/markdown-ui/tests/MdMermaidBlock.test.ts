import { afterEach, expect, test } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import { vi } from 'vitest'

vi.mock('@osdlc/markdown-render-vue', () => ({
  MermaidBlock: {
    props: ['node', 'theme'],
    render(this: { theme: string }) {
      return h('div', { 'data-testid': 'mermaid', 'data-theme': this.theme })
    },
  },
}))

import MdMermaidBlock from '../app/components/MdMermaidBlock'

const globals = globalThis as Record<string, unknown>
let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  delete globals.useDsTheme
})

function mount(isDark: ReturnType<typeof ref<boolean>>): HTMLElement {
  globals.useDsTheme = () => ({ isDark })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(MdMermaidBlock, { node: { type: 'element' } as never }) })
  app.mount(host)
  mounted = { app, host }
  return host
}

const theme = (host: HTMLElement) =>
  host.querySelector('[data-testid="mermaid"]')?.getAttribute('data-theme')

test('binds the diagram theme to light mode', () => {
  expect(theme(mount(ref(false)))).toBe('default')
})

test('binds the diagram theme to dark mode, and follows a switch', async () => {
  const isDark = ref(true)
  const host = mount(isDark)
  expect(theme(host)).toBe('dark')
  isDark.value = false
  await Promise.resolve()
  expect(theme(host)).toBe('default')
})
