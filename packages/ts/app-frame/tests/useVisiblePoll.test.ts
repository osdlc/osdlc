import { afterEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { useVisiblePoll } from '../app/composables/useVisiblePoll'

let app: App | null = null
let hidden = false
Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })

afterEach(() => {
  app?.unmount()
  app = null
  hidden = false
})

function mount(intervalMs: number) {
  let ticks = 0
  app = createApp(
    defineComponent({
      setup() {
        useVisiblePoll(() => void ticks++, intervalMs)
        return () => h('div')
      },
    }),
  )
  app.mount(document.createElement('div'))
  return { ticks: () => ticks, unmount: () => app!.unmount() }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const setHidden = (next: boolean) => {
  hidden = next
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useVisiblePoll', () => {
  test('ticks at once on mount, then on its interval', async () => {
    const t = mount(10)
    expect(t.ticks()).toBe(1)
    await wait(55)
    expect(t.ticks()).toBeGreaterThanOrEqual(3)
  })

  test('stops ticking while hidden', async () => {
    const t = mount(10)
    setHidden(true)
    const before = t.ticks()
    await wait(55)
    expect(t.ticks()).toBe(before)
  })

  test('ticks once at once when it becomes visible again', () => {
    const t = mount(60_000)
    setHidden(true)
    expect(t.ticks()).toBe(1)
    setHidden(false)
    expect(t.ticks()).toBe(2)
  })

  test('does not start its interval when mounted hidden', async () => {
    hidden = true
    const t = mount(10)
    await wait(40)
    expect(t.ticks()).toBe(1)
  })

  test('stops on unmount', async () => {
    const t = mount(10)
    t.unmount()
    const after = t.ticks()
    setHidden(false)
    await wait(40)
    expect(t.ticks()).toBe(after)
  })
})
