/**
 * The `axis` option: a group lays out along a row (default) or a column.
 *
 * Controller maths are asserted on a bare controller; markup, the horizontal
 * divider and its keyboard resize on a mounted <PaneGroup> in the headless
 * renderer, plus one real-DOM keydown in jsdom. Row behaviour is pinned both
 * by the other controller suites and by the "default is row" block below.
 */
import { beforeAll, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import { applyDividerDrag } from '../src/dividerDrag.ts'
import { createPaneGroup, type PaneConfig, type PaneGroupController } from '../src/usePaneGroup.ts'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

// <PaneGroup> observes its own size on mount; the headless renderer has no layout.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
})

const STACK: PaneConfig[] = [
  { id: 'main', mode: 'flex', minWidth: 100 },
  { id: 'panel', mode: 'resizable', width: 200, minWidth: 80, collapsible: true, side: 'end' },
]

function findAll(node: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []) {
  if (pred(node)) out.push(node)
  for (const child of node.children) findAll(child, pred, out)
  return out
}
const byClass = (cls: string) => (n: StubNode) =>
  String(n.props.class ?? '')
    .split(' ')
    .includes(cls)

function styleOf(n: StubNode): Record<string, unknown> {
  const raw = n.props.style
  const list = Array.isArray(raw) ? raw : [raw]
  return Object.assign({}, ...list.filter(Boolean))
}

function mountGroup(panes: PaneConfig[], axis?: 'row' | 'column') {
  let ctl!: PaneGroupController
  const Root = defineComponent({
    setup() {
      return () =>
        h(
          PaneGroup,
          {
            panes: panes.map((p) => ({ ...p })),
            ...(axis ? { axis } : {}),
            animate: false,
            ref: (inst: unknown) => {
              if (inst) ctl = (inst as { controller: PaneGroupController }).controller
            },
          },
          {
            main: () => h('div', {}, 'm'),
            panel: () => h('div', {}, 'p'),
          },
        )
    },
  })
  const { app, root } = mountHeadless(Root)
  return { app, root, ctl }
}

describe('column controller', () => {
  test('defaults to row', () => {
    expect(createPaneGroup(STACK).axis).toBe('row')
    expect(createPaneGroup(STACK, { axis: 'column' }).axis).toBe('column')
  })

  test('clamps resizable sizes to the container extent along the axis', () => {
    const ctl = createPaneGroup(
      [
        { id: 'main', mode: 'flex', minWidth: 100 },
        { id: 'panel', mode: 'resizable', width: 900, minWidth: 80 },
      ],
      { axis: 'column' },
    )
    // 600 tall: main reserves its 100 floor, one 5px divider, panel gets the rest.
    ctl.containerWidth.value = 600
    ctl.enforceConstraints()
    expect(ctl.state.panel!.width).toBe(495)
  })

  test('the clamp is the same arithmetic as a row of equal extent', () => {
    const panes: PaneConfig[] = [
      { id: 'a', mode: 'resizable', width: 700, minWidth: 100 },
      { id: 'b', mode: 'resizable', width: 700, minWidth: 100 },
      { id: 'c', mode: 'flex', minWidth: 150 },
    ]
    const sizes = (axis: 'row' | 'column') => {
      const ctl = createPaneGroup(
        panes.map((p) => ({ ...p })),
        { axis },
      )
      ctl.containerWidth.value = 800
      ctl.enforceConstraints()
      return [ctl.state.a!.width, ctl.state.b!.width]
    }
    expect(sizes('column')).toEqual(sizes('row'))
  })

  test('collapse and expand restore the remembered size', () => {
    const ctl = createPaneGroup(STACK, { axis: 'column' })
    ctl.containerWidth.value = 800
    ctl.resize('panel', 300)
    ctl.collapse('panel')
    expect(ctl.state.panel!.collapsed).toBe(true)
    ctl.expand('panel')
    expect(ctl.state.panel!.width).toBe(300)
  })

  test('applyDividerDrag trades size between stacked panes', () => {
    const ctl = createPaneGroup(
      [
        { id: 'top', mode: 'resizable', width: 300, minWidth: 100 },
        { id: 'bottom', mode: 'resizable', width: 295, minWidth: 100 },
      ],
      { axis: 'column' },
    )
    ctl.containerWidth.value = 600
    applyDividerDrag(ctl, 'top', 'bottom', 300, 295, -50)
    expect(ctl.state.top!.width).toBe(250)
    expect(ctl.state.bottom!.width).toBe(345)
  })
})

describe('column markup', () => {
  test('panes size height, not width, and the group is flagged', () => {
    const { app, root } = mountGroup(STACK, 'column')
    const [group] = findAll(root, byClass('pane-group'))
    expect(byClass('pane-group--column')(group!)).toBe(true)

    const [main, panel] = findAll(root, (n) => 'data-pane' in n.props)
    expect(styleOf(main!)).toEqual({ minHeight: '100px', flexGrow: 1, flexShrink: 1 })
    expect(styleOf(panel!)).toMatchObject({ height: '200px', minHeight: '80px' })
    expect(styleOf(panel!)).not.toHaveProperty('width')
    expect(byClass('pane--column')(panel!)).toBe(true)
    app.unmount()
  })

  test('renders a horizontal, focusable divider between the panes', () => {
    const { app, root } = mountGroup(STACK, 'column')
    const [divider] = findAll(root, byClass('pane-divider'))
    expect(divider!.props.role).toBe('separator')
    expect(divider!.props['aria-orientation']).toBe('horizontal')
    expect(divider!.props.tabindex).toBe(0)
    expect(byClass('pane-divider--column')(divider!)).toBe(true)
    app.unmount()
  })

  test('arrow keys move the divider; Shift takes a larger step', async () => {
    const { app, root, ctl } = mountGroup(
      [
        { id: 'main', mode: 'resizable', width: 300, minWidth: 100 },
        { id: 'panel', mode: 'resizable', width: 295, minWidth: 100 },
      ],
      'column',
    )
    ctl.containerWidth.value = 600
    const [divider] = findAll(root, byClass('pane-divider'))
    const press = (key: string, shiftKey = false) => {
      let prevented = false
      ;(divider!.props.onKeydown as (e: unknown) => void)({
        key,
        shiftKey,
        preventDefault: () => (prevented = true),
      })
      return prevented
    }

    expect(press('ArrowDown')).toBe(true)
    expect([ctl.state.main!.width, ctl.state.panel!.width]).toEqual([316, 279])
    press('ArrowUp', true)
    expect([ctl.state.main!.width, ctl.state.panel!.width]).toEqual([252, 343])
    expect(press('ArrowLeft')).toBe(false) // not this axis
    expect(ctl.state.main!.width).toBe(252)

    // Stops at the neighbour's minimum, like a drag.
    for (let i = 0; i < 20; i++) press('ArrowUp', true)
    expect(ctl.state.main!.width).toBe(100)
    await nextTick()
    app.unmount()
  })

  test('modified arrows are left to the app', () => {
    const { app, root, ctl } = mountGroup(
      [
        { id: 'main', mode: 'resizable', width: 300, minWidth: 100 },
        { id: 'panel', mode: 'resizable', width: 295, minWidth: 100 },
      ],
      'column',
    )
    ctl.containerWidth.value = 600
    const [divider] = findAll(root, byClass('pane-divider'))
    for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
      let prevented = false
      ;(divider!.props.onKeydown as (e: unknown) => void)({
        key: 'ArrowDown',
        [mod]: true,
        preventDefault: () => (prevented = true),
      })
      expect(prevented).toBe(false)
    }
    expect(ctl.state.main!.width).toBe(300)
    app.unmount()
  })

  test('a flex pane above a resizable pane: ArrowDown shrinks the bottom one', () => {
    const { app, root, ctl } = mountGroup(STACK, 'column')
    ctl.containerWidth.value = 600
    const [divider] = findAll(root, byClass('pane-divider'))
    ;(divider!.props.onKeydown as (e: unknown) => void)({
      key: 'ArrowDown',
      preventDefault: () => {},
    })
    expect(ctl.state.panel!.width).toBe(184)
    app.unmount()
  })

  test('a real DOM keydown reaches the divider and is default-prevented', async () => {
    let ctl!: PaneGroupController
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      render: () =>
        h(
          PaneGroup,
          {
            panes: STACK.map((p) => ({ ...p })),
            axis: 'column',
            animate: false,
            ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
          },
          { main: () => h('div', 'm'), panel: () => h('div', 'p') },
        ),
    })
    app.mount(host)
    ctl.containerWidth.value = 600
    const divider = host.querySelector('.pane-divider')!
    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    divider.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(ctl.state.panel!.width).toBe(184)
    const mod = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    divider.dispatchEvent(mod)
    expect(mod.defaultPrevented).toBe(false)
    await nextTick()
    app.unmount()
    host.remove()
  })

  test('a column group nests inside a row group', () => {
    let inner!: PaneGroupController
    let outer!: PaneGroupController
    const Root = defineComponent({
      setup() {
        return () =>
          h(
            PaneGroup,
            {
              axis: 'row',
              panes: [
                { id: 'side', mode: 'resizable', width: 220, minWidth: 100 },
                { id: 'body', mode: 'flex', minWidth: 200 },
              ],
              animate: false,
              ref: (i: unknown) =>
                i && (outer = (i as { controller: PaneGroupController }).controller),
            },
            {
              side: () => h('div', {}, 's'),
              body: () =>
                h(
                  PaneGroup,
                  {
                    axis: 'column',
                    panes: [
                      { id: 'editor', mode: 'flex', minWidth: 100 },
                      { id: 'terminal', mode: 'resizable', width: 180, minWidth: 60 },
                    ],
                    animate: false,
                    ref: (i: unknown) =>
                      i && (inner = (i as { controller: PaneGroupController }).controller),
                  },
                  { editor: () => h('div'), terminal: () => h('div') },
                ),
            },
          )
      },
    })
    const { app, root } = mountHeadless(Root)
    expect(outer.axis).toBe('row')
    expect(inner.axis).toBe('column')

    // Each group clamps against its own axis only.
    outer.containerWidth.value = 1000
    inner.containerWidth.value = 300
    outer.enforceConstraints()
    inner.enforceConstraints()
    expect(outer.state.side!.width).toBe(220)
    expect(inner.state.terminal!.width).toBe(180)
    inner.containerWidth.value = 200
    inner.enforceConstraints()
    expect(inner.state.terminal!.width).toBe(95) // 200 - 100 floor - 5 divider
    expect(outer.state.side!.width).toBe(220)

    const dividers = findAll(root, byClass('pane-divider'))
    expect(dividers.map((d) => byClass('pane-divider--column')(d))).toEqual([false, true])
    app.unmount()
  })
})

describe('the default axis is row, unchanged', () => {
  test('omitting axis renders exactly what axis="row" renders', () => {
    const strip = (n: StubNode): unknown => ({
      tag: n.tag,
      props: Object.fromEntries(
        Object.entries(n.props).filter(([k, v]) => k !== 'ref' && typeof v !== 'function'),
      ),
      text: n.text,
      children: n.children.map(strip),
    })
    const a = mountGroup(STACK)
    const b = mountGroup(STACK, 'row')
    expect(strip(a.root)).toEqual(strip(b.root))
    a.app.unmount()
    b.app.unmount()
  })

  test('row panes size width and carry no column markup', () => {
    const { app, root } = mountGroup(STACK)
    const [main, panel] = findAll(root, (n) => 'data-pane' in n.props)
    expect(styleOf(main!)).toEqual({ minWidth: '100px', flexGrow: 1, flexShrink: 1 })
    expect(styleOf(panel!)).toMatchObject({ width: '200px', minWidth: '80px' })
    expect(styleOf(panel!)).not.toHaveProperty('height')
    expect(findAll(root, (n) => String(n.props.class ?? '').includes('column'))).toEqual([])
    app.unmount()
  })

  test('the row divider stays pointer-only', () => {
    const { app, root } = mountGroup(STACK)
    const [divider] = findAll(root, byClass('pane-divider'))
    expect(divider!.props.role).toBeUndefined()
    expect(divider!.props.tabindex).toBeUndefined()
    app.unmount()
  })
})
