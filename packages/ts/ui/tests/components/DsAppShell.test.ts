/** The shell ends above the on-screen keyboard, which iOS lays over the page. */
import { afterEach, expect, test } from 'vitest'
import { createApp, nextTick } from 'vue'
import DsAppShell from '../../app/components/DsAppShell.vue'

const page = window as { visualViewport: unknown }
const original = page.visualViewport
afterEach(() => {
  page.visualViewport = original
})

test('the keyboard shortens it, and nothing is set without one', async () => {
  const listeners: Array<() => void> = []
  const viewport = {
    scale: 1,
    offsetTop: 0,
    height: window.innerHeight,
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: () => {},
  }
  page.visualViewport = viewport
  const host = document.createElement('div')
  const app = createApp(DsAppShell)
  app.mount(host)
  const root = host.firstElementChild as HTMLElement
  expect(root.getAttribute('style')).toBeNull()

  viewport.height -= 300
  for (const listener of listeners) listener()
  await nextTick()
  expect(root.style.height).toBe('calc(100dvh - 300px)')
  app.unmount()
})
