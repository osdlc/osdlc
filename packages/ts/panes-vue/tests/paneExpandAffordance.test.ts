/**
 * The way back out of a collapsed pane.
 *
 * A pane collapsed to an app-drawn `collapsed` slot draws its own expand
 * button. Clicking the slot only focuses the pane, so without the button the
 * only route back is chrome the host built elsewhere.
 */
import { describe, expect, test } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import Pane from '../src/Pane.vue'
import { providePaneGroup, type PaneConfig, type PaneGroupController } from '../src/usePaneGroup.ts'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

const PANES: PaneConfig[] = [
  { id: 'scope', mode: 'resizable', width: 240, collapsible: true, collapsed: true },
  { id: 'main', mode: 'flex', minWidth: 320 },
]

function findAll(node: StubNode, prop: string, out: StubNode[] = []): StubNode[] {
  if (prop in node.props) out.push(node)
  for (const child of node.children) findAll(child, prop, out)
  return out
}

/** Mount one collapsed pane that draws its own collapsed content. */
function mountWithCollapsedSlot() {
  let controller!: PaneGroupController
  const Root = defineComponent({
    setup() {
      controller = providePaneGroup(PANES)
      return () => h(Pane, { paneId: 'scope' }, { collapsed: () => h('div', {}, 'app rail') })
    },
  })
  const { app, root } = mountHeadless(Root)
  return { app, root, ctl: controller }
}

describe('a collapsed pane offers its own expand control', () => {
  test('the control is rendered, labelled, and enabled while collapsed', () => {
    const { root, app, ctl } = mountWithCollapsedSlot()

    const [expand] = findAll(root, 'data-pane-expand')
    expect(expand).toBeDefined()
    expect(expand!.props['aria-label']).toBe('Expand scope')
    expect(expand!.props.disabled).toBe(false)
    expect(ctl.state.scope!.collapsed).toBe(true)
    app.unmount()
  })

  test('clicking it expands the pane', async () => {
    const { root, app, ctl } = mountWithCollapsedSlot()

    const [expand] = findAll(root, 'data-pane-expand')
    ;(expand!.props.onClick as (e: unknown) => void)({ stopPropagation() {} })
    await nextTick()

    expect(ctl.state.scope!.collapsed).toBe(false)
    app.unmount()
  })

  test('it is disabled once the pane is open, so it is not a second tab stop', async () => {
    const { root, app, ctl } = mountWithCollapsedSlot()

    ctl.expand('scope')
    await nextTick()

    const [expand] = findAll(root, 'data-pane-expand')
    expect(expand!.props.disabled).toBe(true)
    expect(expand!.props['aria-hidden']).toBe('true')
    app.unmount()
  })
})
