// Links from the data and from a host's function: only relative and http(s) ones are followed.
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { DetailsClient, GraphView, PackageView } from '@osdlc/system-model-views'
import { EntityDetails, EntityOverview, ModelGraph } from '../src/index.ts'

vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    props: ['nodes'],
    emits: ['nodeHover', 'nodeClick'],
    setup:
      (props, { emit }) =>
      () =>
        h('button', {
          onClick: () => (emit('nodeHover', props.nodes[0]), emit('nodeClick', props.nodes[0])),
        }),
  }),
}))

const graph: GraphView = {
  nodes: [{ id: 'a', kind: 'package', label: 'a', side: 'focus' }],
  edges: [],
}
const bad = [
  null as unknown as string,
  'javascript:void 0',
  ' java\tscript:void 0',
  'data:text/html,x',
]

afterEach(() => vi.unstubAllGlobals())

describe('links', () => {
  it('ModelGraph opens, and offers to open, only a link it follows', async () => {
    const click = async (href: string) => {
      const w = mount(ModelGraph, { props: { graph, links: { a: href } } })
      const location = { href: '' }
      vi.stubGlobal('window', { location })
      w.get('button').element.click()
      vi.unstubAllGlobals()
      await flushPromises()
      return [w.find('.hint').exists(), location.href]
    }
    for (const ok of ['/a/', 'a.html', 'https://example.test/a'])
      expect(await click(ok)).toEqual([true, ok])
    for (const href of bad) expect(await click(href)).toEqual([false, ''])
  })

  it.each([
    ['EntityDetails', EntityDetails],
    ['EntityOverview', EntityOverview],
  ])('%s links a capability only to a page', async (_name, Panel) => {
    const pkg = {
      ref: { id: 'a', kind: 'package', label: 'a' },
      mirrors: [],
      usedByElsewhere: [],
      tools: [],
      tasks: [],
      libraries: [],
      realizes: [{ id: 'cap:c', kind: 'capability', label: 'c' }],
    } as unknown as PackageView
    const client: DetailsClient = { entity: async () => pkg, level: async () => undefined }
    const links = async (href: string) => {
      const w = mount(Panel, { props: { client, id: 'a', hrefOf: () => href } })
      await flushPromises()
      return w.findAll('a').map((a) => a.attributes('href'))
    }
    expect(await links('/c/')).toEqual(['/c/'])
    for (const href of bad) expect(await links(href)).toEqual([])
  })
})
