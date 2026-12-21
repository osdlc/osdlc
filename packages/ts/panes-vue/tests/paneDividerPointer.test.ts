/**
 * A divider drag ends on `pointercancel` as well as `pointerup`. A touch pan
 * the browser takes over fires `pointercancel`, and no `pointerup` follows.
 */
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneConfig, PaneGroupController } from '../src/usePaneGroup.ts'

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
  // jsdom implements no pointer capture.
  HTMLElement.prototype.setPointerCapture ??= () => {}
})

const PAIR: PaneConfig[] = [
  { id: 'a', mode: 'resizable', width: 500, minWidth: 200 },
  { id: 'b', mode: 'flex', minWidth: 200 },
]

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function mount() {
  let ctl!: PaneGroupController
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(
        PaneGroup,
        {
          panes: PAIR.map((p) => ({ ...p })),
          animate: false,
          ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
        },
        { a: () => h('div', 'a'), b: () => h('div', 'b') },
      ),
  })
  app.mount(host)
  cleanup = () => {
    app.unmount()
    host.remove()
  }
  ctl.containerWidth.value = 1000
  return { host, ctl }
}

function pointer(type: string, clientX: number) {
  return new MouseEvent(type, { button: 0, clientX, bubbles: true })
}

describe('divider pointer drag', () => {
  test('pointercancel ends the drag: no overlay, no drag flag, later moves resize nothing', async () => {
    const { host, ctl } = mount()
    const divider = host.querySelector('.pane-divider')!
    divider.dispatchEvent(pointer('pointerdown', 500))
    await nextTick()
    expect(ctl.isDragging.value).toBe(true)
    expect(document.querySelector('.pane-divider__overlay')).not.toBeNull()

    document.dispatchEvent(pointer('pointercancel', 500))
    await nextTick()
    expect(ctl.isDragging.value, 'drag flag clears on pointercancel').toBe(false)
    expect(document.querySelector('.pane-divider__overlay'), 'overlay is removed').toBeNull()

    document.dispatchEvent(pointer('pointermove', 600))
    expect(ctl.state.a!.width, 'a stray move after the cancel resizes nothing').toBe(500)
  })

  test('pointerup still ends the drag', async () => {
    const { host, ctl } = mount()
    host.querySelector('.pane-divider')!.dispatchEvent(pointer('pointerdown', 500))
    document.dispatchEvent(pointer('pointermove', 540))
    expect(ctl.state.a!.width).toBe(540)
    document.dispatchEvent(pointer('pointerup', 540))
    await nextTick()
    expect(ctl.isDragging.value).toBe(false)
    document.dispatchEvent(pointer('pointermove', 600))
    expect(ctl.state.a!.width).toBe(540)
  })
})
