import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { SHARD_PATHS } from '@osdlc/system-model-contract'
import { crossRepoView, neighbourhoodGraph } from '@osdlc/system-model-views'
import { edges, nodes, query } from './support/model.ts'

// Importing the module registers the element, as a page does with a script tag.
vi.mock('@osdlc/graph-canvas-vue/style.css', () => ({}))
// jsdom has no canvas or WebGL, so the renderer is replaced by a stub that shows its nodes.
vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    props: ['nodes', 'edges'],
    setup: (props) => () => h('div', { class: 'stub-canvas' }, `${props.nodes.length} nodes`),
  }),
}))

const files = async (): Promise<Record<string, unknown>> => {
  const out: Record<string, unknown> = {
    [SHARD_PATHS.links]: {},
    [SHARD_PATHS.view('cross-repo')]: await crossRepoView(query),
    [SHARD_PATHS.view('structure')]: await neighbourhoodGraph(query, 'pkg:npm/app'),
  }
  for (const n of nodes)
    out[SHARD_PATHS.node(n.id)] = {
      node: n,
      out: edges.filter((e) => e.from === n.id),
      in: edges.filter((e) => e.to === n.id),
    }
  return out
}

const mountElement = async (attrs: Record<string, string>) => {
  const el = document.createElement('system-model-graph')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.append(el)
  await vi.waitFor(() => expect(el.querySelector('p.sm-graph-loading')).toBeNull())
  await flushPromises()
  return el
}

beforeAll(async () => {
  await import('../src/element/system-model-graph.ts')
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('<system-model-graph>', () => {
  it('is registered', () => {
    expect(customElements.get('system-model-graph')).toBeDefined()
  })

  describe('with the shards served', () => {
    const serve = async () => {
      const served = await files()
      vi.stubGlobal('fetch', async (url: string) => {
        const body = served[url.replace('http://host/data/', '')]
        return body === undefined
          ? new Response('', { status: 404 })
          : new Response(JSON.stringify(body))
      })
    }

    it('draws a node neighbourhood', async () => {
      await serve()
      const el = await mountElement({ data: 'http://host/data', node: 'pkg:npm/app' })
      const expected = (await neighbourhoodGraph(query, 'pkg:npm/app'))!.nodes.length
      expect(el.querySelector('.stub-canvas')?.textContent).toBe(`${expected} nodes`)
    })

    it('draws the repos view', async () => {
      await serve()
      const el = await mountElement({ data: 'http://host/data', view: 'repos' })
      expect(el.querySelector('.stub-canvas')).not.toBeNull()
    })

    it('draws a named graph view', async () => {
      await serve()
      const el = await mountElement({ data: 'http://host/data', graph: 'structure' })
      expect(el.querySelector('.stub-canvas')).not.toBeNull()
    })

    it('says what is missing', async () => {
      await serve()
      const none = await mountElement({ data: 'http://host/data' })
      expect(none.textContent).toContain('a neighbourhood needs a node attribute')
      const view = await mountElement({ data: 'http://host/data', graph: 'nope' })
      expect(view.textContent).toContain('no view nope in this build')
      const node = await mountElement({ data: 'http://host/data', node: 'pkg:npm/ghost' })
      expect(node.textContent).toContain('no node pkg:npm/ghost')
    })

    it('reloads when an attribute changes', async () => {
      await serve()
      const el = await mountElement({ data: 'http://host/data', graph: 'nope' })
      expect(el.textContent).toContain('Graph unavailable')
      el.setAttribute('graph', 'structure')
      await vi.waitFor(() => expect(el.querySelector('.stub-canvas')).not.toBeNull())
      expect(el.textContent).not.toContain('Graph unavailable')
    })
  })

  it('ignores a load that a newer attribute change has overtaken', async () => {
    const served = await files()
    const gate: { open: () => void } = { open: () => {} }
    const slow = new Promise<void>((r) => (gate.open = r))
    vi.stubGlobal('fetch', async (url: string) => {
      const name = url.replace('http://host/data/', '')
      if (name === SHARD_PATHS.view('slow')) await slow
      const body = name === SHARD_PATHS.view('slow') ? { nodes: [], edges: [] } : served[name]
      return body === undefined
        ? new Response('', { status: 404 })
        : new Response(JSON.stringify(body))
    })
    const el = document.createElement('system-model-graph')
    el.setAttribute('data', 'http://host/data')
    el.setAttribute('graph', 'slow')
    document.body.append(el)
    el.setAttribute('graph', 'structure')
    await vi.waitFor(() => expect(el.querySelector('.stub-canvas')).not.toBeNull())
    const shown = el.querySelector('.stub-canvas')?.textContent
    gate.open()
    await flushPromises()
    expect(el.querySelector('.stub-canvas')?.textContent).toBe(shown)
    expect(shown).not.toBe('0 nodes')
  })

  it('ignores an older load that fails after a newer graph rendered', async () => {
    const served = await files()
    const gate: { open: () => void } = { open: () => {} }
    const slow = new Promise<void>((r) => (gate.open = r))
    vi.stubGlobal('fetch', async (url: string) => {
      const name = url.replace('http://host/data/', '')
      if (name === SHARD_PATHS.view('slow')) {
        await slow
        return new Response('', { status: 500 })
      }
      const body = served[name]
      return body === undefined
        ? new Response('', { status: 404 })
        : new Response(JSON.stringify(body))
    })
    const el = document.createElement('system-model-graph')
    el.setAttribute('data', 'http://host/data')
    el.setAttribute('graph', 'slow')
    document.body.append(el)
    el.setAttribute('graph', 'structure')
    await vi.waitFor(() => expect(el.querySelector('.stub-canvas')).not.toBeNull())
    gate.open()
    await flushPromises()
    expect(el.querySelector('.stub-canvas')).not.toBeNull()
    expect(el.textContent).not.toContain('Graph unavailable')
  })

  it('shows the error when the fetch fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
    const el = await mountElement({ data: 'http://host/data', node: 'pkg:npm/app' })
    expect(el.textContent).toContain('Graph unavailable')
  })
})
