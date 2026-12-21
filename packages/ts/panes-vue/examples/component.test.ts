import {
  createPaneGroup,
  PaneGroup,
  PaneGroupKey,
  providePaneGroup,
  usePaneGroup,
  type PaneConfig,
} from '@osdlc/panes-vue'
import { mountHeadless, waitFor, type StubNode } from '@osdlc/panes-vue/testing/headlessRenderer'
import { defineComponent, h, inject } from 'vue'
import { beforeAll, expect, test } from 'vitest'

// PaneGroup measures its container with a ResizeObserver; jsdom has none.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const panes: PaneConfig[] = [
  { id: 'nav', mode: 'resizable', width: 240, minWidth: 160, collapsible: true, title: 'Nav' },
  { id: 'main', mode: 'flex', minWidth: 320 },
]

const texts = (node: StubNode): string[] => [
  ...(node.tag === '#text' ? [node.text] : []),
  ...node.children.flatMap(texts),
]

test('PaneGroup fills each region through the slot named for its id', async () => {
  const App = defineComponent(
    () => () => h(PaneGroup, { panes }, { nav: () => 'nav content', main: () => 'main content' }),
  )
  const { root, app } = mountHeadless(App)
  await waitFor(() => texts(root).includes('main content'), 'the main slot')
  expect(texts(root)).toContain('nav content')
  app.unmount()
})

test('a descendant reads the controller PaneGroup provides', async () => {
  let seen: unknown
  const Probe = defineComponent(() => {
    seen = usePaneGroup()
    expect(inject(PaneGroupKey)).toBe(seen)
    return () => null
  })
  const App = defineComponent(() => () => h(PaneGroup, { panes }, { main: () => h(Probe) }))
  const { app } = mountHeadless(App)
  await waitFor(() => seen !== undefined, 'the probe')
  expect(typeof (seen as { toggle: unknown }).toggle).toBe('function')
  app.unmount()
})

test('providePaneGroup shares one controller with descendants', async () => {
  let provided: unknown
  let injected: unknown
  const Child = defineComponent(() => {
    injected = usePaneGroup()
    return () => null
  })
  const Parent = defineComponent(() => {
    provided = providePaneGroup(panes)
    return () => h(Child)
  })
  const { app } = mountHeadless(defineComponent(() => () => h(Parent)))
  await waitFor(() => injected !== undefined, 'the child')
  expect(injected).toBe(provided)
  expect(createPaneGroup(panes)).not.toBe(provided)
  app.unmount()
})
