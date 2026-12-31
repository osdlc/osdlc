/**
 * Drawer mode: in a narrow container every collapsible pane is drawn folded and
 * opens over the page, and the user's own collapsed state and widths are kept.
 */
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import { createPaneGroup, type PaneConfig, type PaneGroupController } from '../src/usePaneGroup.ts'

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
})

const PANES: PaneConfig[] = [
  { id: 'list', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, indicator: 'tab' },
  { id: 'main', mode: 'flex', minWidth: 300 },
  {
    id: 'aux',
    mode: 'resizable',
    width: 280,
    minWidth: 200,
    collapsible: true,
    collapsed: true,
    side: 'end',
    indicator: 'tab',
  },
]
const panes = () => PANES.map((p) => ({ ...p }))
const saved = (ctl: PaneGroupController) =>
  ctl.order.map((id) => [id, ctl.state[id]!.collapsed, ctl.state[id]!.preferredWidth])

describe('the controller', () => {
  function group(width = 1200) {
    const ctl = createPaneGroup(panes())
    ctl.containerWidth.value = width
    ctl.enforceConstraints()
    return ctl
  }

  test('narrowing, using the drawers and widening gives back the layout', () => {
    const ctl = group()
    ctl.resize('list', 340)
    const before = saved(ctl)
    const width = ctl.state.list!.width

    ctl.drawers.value = true
    ctl.containerWidth.value = 507
    ctl.enforceConstraints()
    expect(ctl.isFolded('list')).toBe(true)
    expect(ctl.isFolded('main')).toBe(false)
    ctl.toggle('list')
    expect(ctl.peeking.value).toBe('list')
    ctl.toggle('aux')
    expect(ctl.peeking.value).toBe('aux')
    ctl.toggle('aux')
    expect(ctl.peeking.value).toBeNull()
    ctl.toggle('list')
    expect(saved(ctl)).toEqual(before)

    ctl.containerWidth.value = 1200
    ctl.drawers.value = false
    expect(ctl.peeking.value, 'no overlay is left behind').toBeNull()
    expect(ctl.isFolded('list')).toBe(false)
    expect(ctl.isFolded('aux'), 'what the user collapsed stays so').toBe(true)
    expect(saved(ctl)).toEqual(before)
    expect(ctl.state.list!.width).toBe(width)
  })

  test('a drawer leaves a strip of the page free', () => {
    const ctl = group(507)
    ctl.resize('list', 600)
    ctl.drawers.value = true
    // 507, less two 21px tabs and 44px to tap on.
    expect(ctl.drawerWidthOf('list')).toBe(421)
    expect(ctl.drawerWidthOf('aux')).toBe(280)
  })

  test('a pane with nothing left to lay it over fills the group', () => {
    const ctl = group(507)
    ctl.drawers.value = true
    ctl.hide('main')
    expect(ctl.isFolded('list')).toBe(false)
    ctl.show('main')
    expect(ctl.isFolded('list')).toBe(true)
  })
})

describe('the component', () => {
  let cleanup: (() => void) | null = null
  afterEach(() => {
    cleanup?.()
    cleanup = null
  })

  async function mount() {
    let ctl!: PaneGroupController
    const drawers = ref(true)
    const host = document.createElement('div')
    const elsewhere = document.createElement('div')
    document.body.append(host, elsewhere)
    const app = createApp({
      render: () => [
        h('button', { class: 'chrome' }),
        h('button', { class: 'toggle', onClick: () => ctl.toggle('list') }),
        h(
          PaneGroup,
          {
            panes: panes(),
            drawers: drawers.value,
            ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
          },
          {
            list: () => h('button', { class: 'row' }),
            main: () => h('div'),
            'aux-collapsed': ({ pane }: { pane: { collapsed: boolean } }) =>
              h('i', { class: 'rail', 'data-collapsed': String(pane.collapsed) }),
          },
        ),
      ],
    })
    app.mount(host)
    cleanup = () => {
      app.unmount()
      host.remove()
      elsewhere.remove()
    }
    await nextTick()
    const at = (selector: string) => host.querySelector<HTMLElement>(selector)!
    const click = async (el: HTMLElement) => {
      el.click()
      await new Promise((resolve) => setTimeout(resolve))
    }
    return { host, elsewhere, ctl, drawers, at, click }
  }
  const STRIP = '[data-pane="list"] .pane-indicator'

  test('a tap on the strip opens the drawer, and the scrim closes it', async () => {
    const { at, click, ctl } = await mount()
    const body = at('[data-pane="list"] .pane__body')
    expect(body.inert ?? body.hasAttribute('inert')).toBeTruthy()
    await click(at(STRIP))
    expect(ctl.peeking.value).toBe('list')
    expect(body.getAttribute('role')).toBe('dialog')
    expect(document.activeElement).toBe(body)
    expect(at(STRIP).getAttribute('aria-expanded')).toBe('true')

    await click(at('.row'))
    expect(ctl.peeking.value, 'a tap inside keeps it open').toBe('list')
    await click(at('[data-pane-scrim]'))
    expect(ctl.peeking.value).toBeNull()
    expect(at('[data-pane-scrim]')).toBeNull()
    expect(ctl.state.list!.collapsed).toBe(false)
  })

  test('hover does not open it, and a finger that lifts does not close it', async () => {
    const { at, click, ctl } = await mount()
    ctl.setIndicatorDefault('peek')
    ctl.setIndicatorOverride('list', 'peek')
    await nextTick()
    at(STRIP).dispatchEvent(new Event('pointerenter'))
    expect(ctl.peeking.value).toBeNull()
    await click(at(STRIP))
    at('[data-pane="list"] .pane__body').dispatchEvent(new Event('pointerleave'))
    expect(ctl.peeking.value).toBe('list')
  })

  test('Escape closes it, once, unless something inside took the key', async () => {
    const { at, click, ctl } = await mount()
    await click(at(STRIP))
    const press = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      at('.row').dispatchEvent(event)
      return event
    }
    const take = (event: Event) => event.preventDefault()
    at('.row').addEventListener('keydown', take)
    press()
    expect(ctl.peeking.value).toBe('list')
    at('.row').removeEventListener('keydown', take)
    expect(press().defaultPrevented).toBe(true)
    expect(ctl.peeking.value).toBeNull()
    expect(press().defaultPrevented, 'a closed drawer leaves the key alone').toBe(false)
  })

  test('Escape in a dialog teleported out of the drawer is for the dialog', async () => {
    const { at, click, ctl, elsewhere } = await mount()
    await click(at(STRIP))
    let seen: boolean | null = null
    const layer = (event: Event) => (seen = event.defaultPrevented)
    window.addEventListener('keydown', layer)
    elsewhere.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    window.removeEventListener('keydown', layer)
    expect(seen).toBe(false)
    expect(ctl.peeking.value).toBe('list')
  })

  test('Escape in an open combobox in the drawer is for its list', async () => {
    const { at, click, ctl } = await mount()
    await click(at(STRIP))
    const press = () =>
      at('.row').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    at('.row').setAttribute('role', 'combobox')
    at('.row').setAttribute('aria-expanded', 'true')
    press()
    expect(ctl.peeking.value).toBe('list')
    at('.row').setAttribute('aria-expanded', 'false')
    press()
    expect(ctl.peeking.value).toBeNull()
  })

  test('focus goes back to the strip from anything in the drawer', async () => {
    const { at, click, ctl } = await mount()
    await click(at(STRIP))
    at('.row').focus()
    ctl.setPeeking(null)
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(at(STRIP))
  })

  test('a tap on the app around the group closes it, a tap in a teleported menu does not', async () => {
    const { at, click, ctl, elsewhere } = await mount()
    await click(at(STRIP))
    await click(elsewhere)
    expect(ctl.peeking.value).toBe('list')
    await click(at('.chrome'))
    expect(ctl.peeking.value).toBeNull()
  })

  test("the host's own toggle opens and closes it with one tap each", async () => {
    const { at, click, ctl } = await mount()
    await click(at('.toggle'))
    expect(ctl.peeking.value).toBe('list')
    await click(at('.toggle'))
    expect(ctl.peeking.value).toBeNull()
  })

  test('the collapsed slot is told how the pane is drawn, and the prop is live', async () => {
    const { at, ctl, drawers } = await mount()
    ctl.expand('aux')
    await nextTick()
    expect(at('.rail').dataset.collapsed).toBe('true')
    drawers.value = false
    await nextTick()
    await nextTick()
    expect(at('.rail').dataset.collapsed).toBe('false')
    expect(at('.pane-divider')).not.toBeNull()
  })
})
