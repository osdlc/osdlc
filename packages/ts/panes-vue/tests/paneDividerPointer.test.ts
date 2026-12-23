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

function mount(panes = PAIR) {
  let ctl!: PaneGroupController
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(
        PaneGroup,
        {
          panes: panes.map((p) => ({ ...p })),
          animate: false,
          ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
        },
        { a: () => h('div', 'a'), b: () => h('div', 'b'), c: () => h('div', 'c') },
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

  test('a second pointer neither moves nor ends the drag', () => {
    const { host, ctl } = mount()
    const divider = host.querySelector('.pane-divider')!
    const finger = (type: string, pointerId: number, clientX: number) =>
      Object.assign(pointer(type, clientX), { pointerId })
    divider.dispatchEvent(finger('pointerdown', 1, 500))
    divider.dispatchEvent(finger('pointerdown', 2, 502))
    document.dispatchEvent(finger('pointermove', 2, 700))
    expect(ctl.state.a!.width).toBe(500)
    document.dispatchEvent(finger('pointerup', 2, 700))
    expect(ctl.isDragging.value).toBe(true)

    document.dispatchEvent(finger('pointermove', 1, 540))
    expect(ctl.state.a!.width).toBe(540)
    document.dispatchEvent(finger('pointerup', 1, 540))
    expect(ctl.isDragging.value).toBe(false)
  })

  test('a divider that goes away ends its own drag, not one of another divider', async () => {
    const { host, ctl } = mount([
      { id: 'a', mode: 'resizable', width: 300, minWidth: 200 },
      { id: 'b', mode: 'flex', minWidth: 200 },
      { id: 'c', mode: 'resizable', width: 300, minWidth: 200, collapsible: true },
    ])
    const [first, second] = host.querySelectorAll('.pane-divider')
    first!.dispatchEvent(pointer('pointerdown', 300))
    ctl.collapse('c')
    await nextTick()
    expect(host.querySelectorAll('.pane-divider')).toHaveLength(1)
    expect(ctl.isDragging.value).toBe(true)
    document.dispatchEvent(pointer('pointerup', 300))

    ctl.expand('c')
    await nextTick()
    expect(second!.isConnected).toBe(false)
    host.querySelectorAll('.pane-divider')[1]!.dispatchEvent(pointer('pointerdown', 700))
    expect(ctl.isDragging.value).toBe(true)
    ctl.collapse('c')
    await nextTick()
    expect(ctl.isDragging.value).toBe(false)
  })

  test('a pointer that cannot be captured starts no drag', () => {
    const { host, ctl } = mount()
    const divider = host.querySelector<HTMLElement>('.pane-divider')!
    divider.setPointerCapture = () => {
      throw new DOMException('no such pointer', 'NotFoundError')
    }
    // jsdom reports a listener's error on window instead of throwing it here.
    const swallow = (e: ErrorEvent) => e.preventDefault()
    window.addEventListener('error', swallow)
    divider.dispatchEvent(pointer('pointerdown', 500))
    window.removeEventListener('error', swallow)
    expect(ctl.isDragging.value).toBe(false)
  })

  test('hiding a neighbour mid-drag ends the drag, so the pane that takes its place keeps its size', async () => {
    const { host, ctl } = mount([
      { id: 'a', mode: 'resizable', width: 300, minWidth: 100 },
      { id: 'b', mode: 'resizable', width: 150, minWidth: 100 },
      { id: 'c', mode: 'resizable', width: 400, minWidth: 100 },
    ])
    host.querySelector('.pane-divider')!.dispatchEvent(pointer('pointerdown', 300))
    ctl.hide('b')
    await nextTick()
    document.dispatchEvent(pointer('pointermove', 301))
    expect([ctl.state.a!.width, ctl.state.c!.width]).toEqual([300, 400])
    expect(ctl.isDragging.value).toBe(false)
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
