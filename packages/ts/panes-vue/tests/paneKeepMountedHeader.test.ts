/**
 * `keepMounted` and `header: false`, both default off.
 *
 * Mounts the real PaneGroup against the real controller, so the assertions are
 * about what a host sees: a stage's instance surviving a hide/show, and a
 * headerless pane still collapsing and expanding.
 */
import { beforeAll, describe, expect, test } from 'vitest'
import { defineComponent, h, nextTick, onMounted } from 'vue'
import { createPaneGroup } from '../src/usePaneGroup.ts'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneConfig, PaneGroupController } from '../src/usePaneGroup.ts'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

// <PaneGroup> observes its own size on mount; the headless renderer has no layout.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
})

function find(node: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] {
  if (pred(node)) out.push(node)
  for (const child of node.children) find(child, pred, out)
  return out
}
const byPane = (id: string) => (n: StubNode) => n.props['data-pane'] === id
const hasClass = (cls: string) => (n: StubNode) =>
  String(n.props.class ?? '')
    .split(' ')
    .includes(cls)

function mountGroup(panes: PaneConfig[]) {
  let mounts = 0
  const Stage = defineComponent({
    setup() {
      onMounted(() => mounts++)
      return () => h('div', { class: 'stage' }, [h('button', { type: 'button' }, 'stage-action')])
    },
  })
  let controller!: PaneGroupController
  const Root = defineComponent({
    setup: () => () =>
      h(
        PaneGroup,
        { panes, axis: 'column' },
        {
          content: ({ controller: c }: { controller: PaneGroupController }) => {
            controller = c
            return h(Stage)
          },
          panel: () => h('div', {}, 'panel'),
        },
      ),
  })
  const { app, root } = mountHeadless(Root)
  return { app, root, ctl: () => controller, mounts: () => mounts }
}

const panes = (
  content: Partial<PaneConfig> = {},
  panel: Partial<PaneConfig> = {},
): PaneConfig[] => [
  { id: 'content', mode: 'flex', minWidth: 120, ...content },
  { id: 'panel', mode: 'resizable', width: 200, minWidth: 80, collapsible: true, ...panel },
]

describe('keepMounted', () => {
  test('the stage instance survives hide and show (maximize and restore)', async () => {
    const { app, root, ctl, mounts } = mountGroup(panes({ keepMounted: true }))
    expect(mounts()).toBe(1)

    ctl().hide('content')
    await nextTick()
    const [pane] = find(root, byPane('content'))
    expect(pane).toBeDefined()
    expect(pane!.props['data-pane-hidden']).toBe('')
    expect(pane!.props.style).toMatchObject({ display: 'none' })
    expect(find(root, hasClass('stage'))).toHaveLength(1)

    ctl().show('content')
    await nextTick()
    expect(find(root, byPane('content'))[0]!.props['data-pane-hidden']).toBeUndefined()
    expect(mounts()).toBe(1)
    app.unmount()
  })

  test('a hidden kept pane has no divider beside it', async () => {
    const { app, root, ctl } = mountGroup(panes({ keepMounted: true }))
    expect(find(root, (n) => n.props.role === 'separator')).toHaveLength(1)
    ctl().hide('content')
    await nextTick()
    expect(find(root, (n) => n.props.role === 'separator')).toHaveLength(0)
    app.unmount()
  })

  test('a hidden kept pane is out of the tab order and the a11y tree', async () => {
    const { app, root, ctl } = mountGroup(panes({ keepMounted: true }))
    ctl().hide('content')
    await nextTick()
    const [pane] = find(root, byPane('content'))
    // display:none removes the whole subtree from the tab order and a11y tree.
    expect(pane!.props.style).toMatchObject({ display: 'none' })
    const focusable = (n: StubNode) =>
      ['button', 'a', 'input', 'select', 'textarea'].includes(String(n.tag)) ||
      n.props.tabindex !== undefined
    const inside = find(pane!, focusable)
    expect(inside.length).toBeGreaterThan(0)
    app.unmount()
  })

  test('default off: a hidden pane unmounts and remounts', async () => {
    const { app, root, ctl, mounts } = mountGroup(panes())
    ctl().hide('content')
    await nextTick()
    expect(find(root, byPane('content'))).toHaveLength(0)
    expect(find(root, hasClass('stage'))).toHaveLength(0)
    ctl().show('content')
    await nextTick()
    expect(mounts()).toBe(2)
    app.unmount()
  })
})

describe('header: false', () => {
  test('default draws the header; header:false omits it', () => {
    const withHeader = mountGroup(panes())
    expect(find(withHeader.root, hasClass('pane__header'))).toHaveLength(1)
    withHeader.app.unmount()

    const headerless = mountGroup(panes({}, { header: false }))
    expect(find(headerless.root, hasClass('pane__header'))).toHaveLength(0)
    headerless.app.unmount()
  })

  test('a headerless pane still collapses, shows its indicator and expands', async () => {
    const { app, root, ctl } = mountGroup(panes({}, { header: false, indicator: 'spine' }))
    expect(find(root, hasClass('pane__collapse'))).toHaveLength(0)

    ctl().collapse('panel')
    await nextTick()
    expect(ctl().state.panel!.collapsed).toBe(true)
    expect(find(root, byPane('panel'))[0]!.props['data-pane-collapsed']).toBe('')

    // The collapsed indicator carries the expand affordance, header or not.
    const expand = find(
      root,
      (n) => n.tag === 'button' && n.props['data-pane-indicator'] === 'spine',
    )
    expect(expand).toHaveLength(1)
    expect(expand[0]!.props['aria-label']).toMatch(/^Expand /)
    ;(expand[0]!.props.onClick as () => void)()
    await nextTick()
    expect(ctl().state.panel!.collapsed).toBe(false)
    app.unmount()
  })

  test('resize state is kept', () => {
    const { app, ctl } = mountGroup(panes({}, { header: false }))
    ctl().resize('panel', 150)
    expect(ctl().state.panel!.width).toBe(150)
    app.unmount()
  })
})

describe('resize maths with a hidden kept pane', () => {
  test('the visible pane can take the full container; the hidden one reserves nothing', () => {
    const ctl = createPaneGroup(panes({ keepMounted: true }))
    ctl.containerWidth.value = 150
    ctl.enforceConstraints()
    // Visible: the flex pane reserves its 120 minimum, so the panel clamps to its 80 minimum.
    expect(ctl.state.panel!.width).toBe(80)

    ctl.state.panel!.width = 200
    ctl.hide('content')
    ctl.enforceConstraints()
    // Hidden: no reserve and no divider, so the panel may take all 150.
    expect(ctl.state.panel!.width).toBe(150)
  })
})
