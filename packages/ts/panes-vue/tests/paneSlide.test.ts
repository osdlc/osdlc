/** The size a pane's content is held at while the pane slides open or shut. */
import { beforeAll, describe, expect, test } from 'vitest'
import { h, nextTick } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneConfig, PaneGroupController } from '../src/usePaneGroup.ts'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
})

function find(node: StubNode, cls: string): StubNode | undefined {
  if (
    String(node.props.class ?? '')
      .split(' ')
      .includes(cls)
  )
    return node
  for (const child of node.children) {
    const found = find(child, cls)
    if (found) return found
  }
  return undefined
}

/** Mounts `pane` before a flex pane in a 700px group. */
async function mountGroup(pane: PaneConfig) {
  let ctl!: PaneGroupController
  const { app, root } = mountHeadless({
    render: () =>
      h(PaneGroup, {
        panes: [pane, { id: 'main', mode: 'flex', minWidth: 320 }],
        ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
      }),
  })
  ctl.containerWidth.value = 700
  ctl.enforceConstraints()
  await nextTick()
  return { app, ctl, bodyStyle: () => find(root, 'pane__body')!.props.style }
}

describe('the body lock', () => {
  test('is the size the container leaves the pane, not its preferred size', async () => {
    const { app, ctl, bodyStyle } = await mountGroup({
      id: 'nav',
      mode: 'resizable',
      width: 600,
      minWidth: 200,
      collapsible: true,
    })
    // 700 - 320 (main) - 5 (divider)
    expect(ctl.state.nav!.width).toBe(375)
    expect(bodyStyle()).toEqual({})

    // The pane's 1px border is part of its 375.
    ctl.collapse('nav')
    await nextTick()
    expect(bodyStyle()).toEqual({ minWidth: '374px' })

    ctl.expand('nav')
    await nextTick()
    expect(bodyStyle()).toEqual({ minWidth: '374px' })
    app.unmount()
  })

  test('is off for a pane flagged collapsed that is not collapsible', async () => {
    const { app, bodyStyle } = await mountGroup({
      id: 'nav',
      mode: 'resizable',
      width: 600,
      minWidth: 200,
      collapsed: true,
    })
    expect(bodyStyle()).toEqual({})
    app.unmount()
  })
})
