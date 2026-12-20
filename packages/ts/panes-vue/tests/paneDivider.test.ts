/**
 * <PaneDivider>'s pointer lifecycle on a <PaneGroup> mounted into jsdom. The
 * divider teleports its drag overlay to `body`, which the headless renderer
 * cannot resolve, so this suite uses the real DOM.
 */
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneConfig, PaneGroupController } from '../src/usePaneGroup.ts'

beforeAll(() => {
  // <PaneGroup> observes its own size on mount; jsdom has no layout.
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
  // jsdom implements no pointer capture.
  HTMLElement.prototype.setPointerCapture ??= () => {}
})

const PANES: PaneConfig[] = [
  { id: 'a', mode: 'resizable', width: 200, minWidth: 100 },
  { id: 'c', mode: 'flex', minWidth: 100 },
]

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mountGroup() {
  let ctl!: PaneGroupController
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(
        PaneGroup,
        {
          panes: PANES.map((p) => ({ ...p })),
          animate: false,
          ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
        },
        { a: () => h('div', 'a'), c: () => h('div', 'c') },
      ),
  })
  app.mount(host)
  mounted = { app, host }
  ctl.containerWidth.value = 1000
  const divider = host.querySelector('.pane-divider')!
  const pointerDown = (clientX: number) =>
    divider.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX, bubbles: true }))
  return { ctl, pointerDown }
}

const overlay = () => document.body.querySelector('.pane-divider__overlay')

/** Wait (bounded) for the drag overlay to leave the DOM after a re-render. */
async function overlayGone() {
  for (let i = 0; i < 50 && overlay(); i++) await nextTick()
  if (overlay()) throw new Error('the drag overlay was never removed')
}

describe('divider drag lifecycle', () => {
  test('pointerup ends the drag', async () => {
    const { ctl, pointerDown } = mountGroup()
    pointerDown(300)
    expect(ctl.isDragging.value).toBe(true)
    document.dispatchEvent(new MouseEvent('pointerup'))
    expect(ctl.isDragging.value).toBe(false)
    await overlayGone()
  })

  test.each(['pointercancel', 'lostpointercapture'])(
    '%s ends the drag, so a later pointer move resizes nothing',
    async (type) => {
      const { ctl, pointerDown } = mountGroup()
      pointerDown(300)
      expect(ctl.isDragging.value).toBe(true)

      document.dispatchEvent(new MouseEvent(type))
      expect(ctl.isDragging.value).toBe(false)
      await overlayGone()

      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 600 }))
      expect(ctl.state.a!.width).toBe(200)
    },
  )
})
