/**
 * `PaneConfig.focusRing`: on by default; `false` marks the pane ringless,
 * and a reactive config switches it without rebuilding the group.
 */
import { describe, expect, test } from 'vitest'
import { defineComponent, h, nextTick, reactive } from 'vue'
import Pane from '../src/Pane.vue'
import { providePaneGroup, type PaneConfig } from '../src/usePaneGroup.ts'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

function paneRoot(node: StubNode): StubNode {
  if (node.props['data-pane'] !== undefined) return node
  for (const child of node.children) {
    const found = paneRoot(child)
    if (found) return found
  }
  return undefined as unknown as StubNode
}

function classOf(node: StubNode): string {
  const c = node.props.class
  if (typeof c === 'string') return c
  return JSON.stringify(c)
}

function mountMain(main: PaneConfig) {
  const Root = defineComponent({
    setup() {
      providePaneGroup([main])
      return () => h(Pane, { paneId: 'main' }, { default: () => h('div', {}, 'stage') })
    },
  })
  return mountHeadless(Root)
}

describe('pane focus ring', () => {
  test('a pane draws the ring by default', () => {
    const { root, app } = mountMain({ id: 'main', mode: 'flex' })
    expect(classOf(paneRoot(root))).not.toContain('pane--ringless')
    app.unmount()
  })

  test('focusRing: false marks the pane ringless, and a reactive config switches it', async () => {
    const main = reactive<PaneConfig>({ id: 'main', mode: 'flex', focusRing: false })
    const { root, app } = mountMain(main)
    expect(classOf(paneRoot(root))).toContain('pane--ringless')
    main.focusRing = true
    await nextTick()
    expect(classOf(paneRoot(root))).not.toContain('pane--ringless')
    app.unmount()
  })
})
