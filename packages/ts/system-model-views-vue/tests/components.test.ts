import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { neighbourhoodGraph } from '@osdlc/system-model-views'
import { EntityDetails, EntityOverview, ModelGraph, ModuleTreemap } from '../src/index.ts'
import { client, query, tree } from './support/model.ts'

const zoom = vi.hoisted(() => vi.fn())

// jsdom has no canvas or WebGL, so the renderer is replaced by a stub that shows its nodes.
vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    props: ['nodes', 'edges'],
    setup: (props, { expose }) => {
      expose({ zoomToFit: zoom, zoomLevel: () => 1 })
      return () => h('div', { class: 'stub-canvas' }, `${props.nodes.length} nodes`)
    },
  }),
}))

describe('ModuleTreemap', () => {
  it('draws the module tree and emits the id of a clicked package', async () => {
    const root = await tree()
    const w = mount(ModuleTreemap, { props: { root } })
    expect(w.find('svg').exists()).toBe(true)
    expect(w.text()).toContain('TypeScript')
    const cell = document.createElement('div')
    cell.dataset.id = 'pkg:npm/x'
    w.get('div').element.appendChild(cell)
    await cell.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(w.emitted('select')).toEqual([['pkg:npm/x']])
  })
})

describe('ModelGraph', () => {
  it('passes every node of the graph to the renderer', async () => {
    const graph = (await neighbourhoodGraph(query, 'pkg:npm/app'))!
    const w = mount(ModelGraph, { props: { graph, theme: 'dark' } })
    expect(w.get('.stub-canvas').text()).toBe(`${graph.nodes.length} nodes`)
  })
})

describe('ModelGraph framing', () => {
  it('frames again when the graph changes, and stops on unmount', async () => {
    vi.useFakeTimers()
    const graph = (await neighbourhoodGraph(query, 'pkg:npm/app'))!
    zoom.mockClear()
    const w = mount(ModelGraph, { props: { graph } })
    vi.advanceTimersByTime(6000)
    expect(zoom).toHaveBeenCalledTimes(3)
    await w.setProps({ graph: { ...graph } })
    vi.advanceTimersByTime(6000)
    expect(zoom).toHaveBeenCalledTimes(6)
    await w.setProps({ graph: { ...graph } })
    w.unmount()
    vi.advanceTimersByTime(6000)
    expect(zoom).toHaveBeenCalledTimes(6)
    vi.useRealTimers()
  })
})

describe('EntityDetails and EntityOverview', () => {
  it('EntityDetails shows a package and its level from the client', async () => {
    const w = mount(EntityDetails, { props: { client, id: 'pkg:npm/app' } })
    await flushPromises()
    expect(w.text()).toContain('At this level')
    expect(w.text()).toContain('vue')
  })

  it('EntityDetails shows the error when the client fails', async () => {
    const failing = { entity: () => Promise.reject(new Error('offline')), level: client.level }
    const w = mount(EntityDetails, { props: { client: failing, id: 'pkg:npm/app' } })
    await flushPromises()
    expect(w.text()).toContain('offline')
  })

  it.each([
    ['EntityDetails', EntityDetails],
    ['EntityOverview', EntityOverview],
  ])('%s drops the previous element when the next load fails', async (_name, Panel) => {
    const flaky = {
      entity: (id: string) =>
        id === 'pkg:npm/app' ? client.entity(id) : Promise.reject(new Error('offline')),
      level: client.level,
    }
    const w = mount(Panel, { props: { client: flaky, id: 'pkg:npm/app' } })
    await flushPromises()
    expect(w.text()).toContain('Tasks')
    await w.setProps({ id: 'pkg:npm/other' })
    await flushPromises()
    expect(w.text()).toContain('offline')
    expect(w.text()).not.toContain('At this level')
    expect(w.text()).not.toContain('Tasks')
  })

  it.each([
    ['EntityDetails', EntityDetails],
    ['EntityOverview', EntityOverview],
  ])('%s draws its treemap in its theme, light by default', async (_name, Panel) => {
    const w = mount(Panel, { props: { client, id: 'pkg:npm/app' } })
    await flushPromises()
    const theme = () => w.getComponent(ModuleTreemap).props('theme')
    expect(theme()).toBe('light')
    await w.setProps({ theme: 'dark' })
    expect(theme()).toBe('dark')
  })

  it('EntityOverview loads the same package', async () => {
    const w = mount(EntityOverview, { props: { client, id: 'pkg:npm/app' } })
    await flushPromises()
    expect(w.text()).toContain('Tasks')
  })
})
