// Regression tests for bugs that were fixed, with a few controls that pass without the fixes too.
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type {
  DetailsClient,
  GraphView,
  LevelView,
  ModuleCell,
  PackageView,
} from '@osdlc/system-model-views'
import { ink } from '@osdlc/graph-canvas-vue/palette'
import { short } from '../src/composables/useEntityLoad.ts'
import { EntityDetails, EntityOverview, ModelGraph, ModuleTreemap } from '../src/index.ts'
import { treemapLegend, treemapSvg } from '../src/render/treemap-svg.ts'

const canvas = vi.hoisted(() => ({ zoomToFit: vi.fn(), zoom: null as number | null }))

// jsdom has no canvas or WebGL. The stub has no zoom level until its renderer has "loaded".
vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    props: ['nodes', 'theme'],
    setup: (props, { expose }) => {
      expose({ zoomToFit: canvas.zoomToFit, zoomLevel: () => canvas.zoom })
      return () => h('div', { class: 'stub-canvas', 'data-theme': props.theme })
    },
  }),
}))

const pkgRef = (id: string) => ({ id, kind: 'package', label: id.slice(id.lastIndexOf('/') + 1) })
const block = (id: string, path: string, logic: number, kind = 'package'): ModuleCell => ({
  name: id.slice(id.lastIndexOf('/') + 1),
  path,
  kind: 'package',
  logic,
  files: 1,
  language: 'Rust',
  ref: { ...pkgRef(id), kind },
})
const tree = (...children: ModuleCell[]): ModuleCell => ({
  name: 'root',
  path: '',
  kind: 'dir',
  logic: children.reduce((n, c) => n + c.logic, 0),
  files: children.length,
  children,
})
const level = (over: Partial<LevelView> = {}): LevelView => ({
  level: { id: 'x', label: 'x', dir: '' },
  packages: 1,
  ecosystems: [],
  aspects: [],
  tools: [],
  tasks: { total: 0, services: 0, ci: 0, byRunner: [], skipped: [] },
  capabilities: 0,
  libraries: 0,
  loc: {
    files: 1,
    logic: 10,
    boilerplate: 0,
    comment: 0,
    doc: 0,
    blank: 0,
    byLanguage: [],
    byRole: [],
    basis: 'tree',
  },
  ...over,
})
const pkg = (over: Partial<PackageView> = {}): PackageView => ({
  ref: pkgRef('pkg:npm/app'),
  description: '',
  dir: '',
  ecosystem: 'node',
  private: false,
  mirrors: [],
  usedByElsewhere: [],
  aspects: [],
  tools: [],
  tasks: [],
  dependsOn: [],
  libraries: [],
  usedBy: [],
  contains: [],
  realizes: [],
  ...over,
})
const serving = (views: Record<string, { pkg?: PackageView; level?: LevelView }>) =>
  ({
    entity: async (id) => views[id]?.pkg,
    level: async (id) => views[id]?.level,
  }) satisfies DetailsClient

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe('ModuleTreemap', () => {
  it('does not select an element around the treemap that has a data-id', async () => {
    const host = document.createElement('div')
    host.dataset.id = 'flow-node-1'
    document.body.append(host)
    const w = mount(ModuleTreemap, {
      props: { root: tree(block('pkg:cargo/a', 'a', 10)) },
      attachTo: host,
    })
    await w.get('svg').trigger('click')
    expect(w.emitted('select')).toBeUndefined()
    await w.get('[data-id="pkg:cargo/a"] rect').trigger('click')
    expect(w.emitted('select')).toEqual([['pkg:cargo/a']])
  })

  it('says repo for a repo drawn as a block', () => {
    const caption = (...cells: ModuleCell[]) =>
      mount(ModuleTreemap, { props: { root: tree(...cells) } })
        .get('figcaption')
        .text()
    const repo = block('repo:github.com/acme/web', 'web', 10, 'repo')
    expect(caption(repo)).toContain('nested repo')
    expect(caption(block('pkg:cargo/a', 'a', 10))).toContain('nested package')
    expect(caption(repo, block('pkg:cargo/a', 'a', 10))).toContain('nested package or repo')
  })
})

describe('treemapSvg and treemapLegend', () => {
  it('hatches a nested package without an id that another SVG on the page could take', () => {
    const { ref: _, ...cell } = block('x', 'x.rs', 10)
    const plain: ModuleCell = { ...cell, kind: 'module' }
    const page = document.createElement('div')
    page.innerHTML = [300, 90]
      .map((size) =>
        treemapSvg(tree(block('pkg:cargo/a', 'a', 10), plain), { width: size, height: size }),
      )
      .join('')
    expect(page.querySelectorAll('[id]')).toHaveLength(0)
    expect(page.innerHTML).not.toContain('url(')
    expect(page.querySelectorAll('svg')).toHaveLength(2)
    for (const svg of page.querySelectorAll('svg')) {
      const hatches = svg.querySelectorAll('[stroke="var(--tm-bg)"]')
      expect(hatches).toHaveLength(1)
      expect(hatches[0]!.closest('g')!.getAttribute('data-id')).toBe('pkg:cargo/a')
    }
  })

  it.each([
    [300, 120],
    [60, 300],
    [31, 31],
  ])('keeps the hatch lines inside the block and evenly spaced at %i by %i', (width, height) => {
    const page = document.createElement('div')
    page.innerHTML = treemapSvg(tree(block('pkg:cargo/a', 'a', 10)), { width, height })
    const cell = page.querySelector('[data-id="pkg:cargo/a"]')!
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) =>
      Number(cell.querySelector('rect')!.getAttribute(k)),
    ) as [number, number, number, number]
    const d = cell.querySelector('path')!.getAttribute('d')!
    const lines = d
      .split('M')
      .slice(1)
      .map((line) => line.split(/[l ]/).map(Number) as [number, number, number, number])
    // A line every 5 * sqrt(2) along the two sides, less one where the ends do not fit a step.
    expect(lines.length).toBeGreaterThanOrEqual(Math.floor((w + h) / (5 * Math.SQRT2)) - 1)
    for (const [i, [x0, y0, dx, dy]] of lines.entries()) {
      expect(dy).toBe(-dx)
      expect(x0).toBeGreaterThanOrEqual(x)
      expect(x0 + dx).toBeLessThanOrEqual(x + w + 0.11)
      expect(y0 + dy).toBeGreaterThanOrEqual(y - 0.11)
      expect(y0).toBeLessThanOrEqual(y + h + 0.06)
      // Every block uses the same steps from the corner of the SVG, so their lines meet up.
      const step = (x0 + y0) / (5 * Math.SQRT2)
      expect(Math.abs(step - Math.round(step))).toBeLessThan(0.02)
      const next = lines[i + 1]
      if (next) expect(Math.abs(next[0] + next[1] - x0 - y0 - 5 * Math.SQRT2)).toBeLessThan(0.21)
    }
  })

  it('names a repo block as a repo in its title', () => {
    const svg = treemapSvg(tree(block('repo:github.com/acme/web', 'web', 10, 'repo')), {
      width: 100,
      height: 100,
    })
    expect(svg).toContain('<title>web (repo) · 10 logic lines in 1 files</title>')
  })

  it('lists the languages that nested packages are coloured by', () => {
    const { language: _, ...plain } = block('pkg:npm/b', 'b', 5)
    const root = tree(block('pkg:cargo/a', 'a', 10), plain)
    const svg = treemapSvg(root, { width: 300, height: 300 })
    const { languages } = treemapLegend(root)
    expect(languages.map((l) => l.language)).toEqual(['Rust', 'Other'])
    for (const l of languages) expect(svg).toContain(`fill="${l.color}"`)
  })
})

describe('ModelGraph', () => {
  const graph: GraphView = {
    nodes: [{ ...pkgRef('pkg:npm/a'), side: 'focus' }],
    edges: [],
  }

  it.each(['light', 'dark'] as const)('writes its legend in the ink of the %s theme', (theme) => {
    const w = mount(ModelGraph, { props: { graph, theme } })
    const probe = document.createElement('i')
    probe.style.color = ink(theme)
    expect((w.element as HTMLElement).style.color).toBe(probe.style.color)
  })

  it('frames the graph when the renderer took longer to load than the last try', () => {
    vi.useFakeTimers()
    canvas.zoomToFit.mockClear()
    canvas.zoom = null
    const w = mount(ModelGraph, { props: { graph } })
    vi.advanceTimersByTime(10_000)
    expect(canvas.zoomToFit).not.toHaveBeenCalled()
    canvas.zoom = 1
    vi.advanceTimersByTime(5000)
    expect(canvas.zoomToFit).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('stops waiting for the renderer on unmount', () => {
    vi.useFakeTimers()
    canvas.zoom = null
    const w = mount(ModelGraph, { props: { graph } })
    vi.advanceTimersByTime(2000)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    w.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('EntityDetails and EntityOverview', () => {
  it.each([
    ['EntityDetails', EntityDetails],
    ['EntityOverview', EntityOverview],
  ])('%s loads again when the client changes', async (_name, Panel) => {
    const task = (label: string) =>
      serving({
        x: {
          pkg: pkg({
            tasks: [
              {
                task: { id: label, kind: 'task', label },
                runner: 'npm',
                runs: '',
                requires: [],
                service: false,
                executes: 'local',
                parameters: [],
              },
            ],
          }),
        },
      })
    const w = mount(Panel, { props: { client: task('from-one'), id: 'x' } })
    await flushPromises()
    expect(w.text()).toContain('from-one')
    await w.setProps({ client: task('from-two') })
    await flushPromises()
    expect(w.text()).toContain('from-two')
    expect(w.text()).not.toContain('from-one')
  })

  it('EntityDetails lists a package that depends on this one in two scopes once', async () => {
    const use = (id: string, scope: string, range: string) => ({ source: pkgRef(id), scope, range })
    const client = serving({
      two: {
        pkg: pkg({
          usedByElsewhere: [
            use('pkg:npm/web', 'peer', '^1'),
            use('pkg:npm/web', 'dev', '1.2.0'),
            use('pkg:npm/api', 'prod', ''),
            use('pkg:npm/api', 'peer', '^1'),
          ],
        }),
      },
      one: { pkg: pkg({ usedByElsewhere: [use('pkg:npm/web', 'prod', '^1')] }) },
    })
    const w = mount(EntityDetails, { props: { client, id: 'two' } })
    const rows = () => w.findAll('section li').map((li) => li.text())
    await flushPromises()
    expect(rows()).toEqual(['web^1, 1.2.0', 'api^1'])
    expect(w.get('h4').text()).toBe('Used in other repos 2')
    await w.setProps({ id: 'one' })
    await flushPromises()
    expect(rows()).toEqual(['web^1'])
  })

  it.each([
    ['EntityDetails', EntityDetails],
    ['EntityOverview', EntityOverview],
  ])('%s keeps no row of the last element when a scope has a library twice', async (_n, Panel) => {
    const lib = (id: string, range: string) => ({ target: pkgRef(id), scope: 'prod', range })
    const client = serving({
      two: { pkg: pkg({ libraries: [lib('x', '^1'), lib('x', '^2'), lib('y', '^1')] }) },
      one: { pkg: pkg({ libraries: [lib('w', '^1'), lib('x', '^3')] }) },
    })
    const w = mount(Panel, { props: { client, id: 'two' } })
    const rows = () => w.findAll('li').map((li) => li.text())
    await flushPromises()
    expect(rows()).toEqual(['x^1', 'x^2', 'y^1'])
    await w.setProps({ id: 'one' })
    await flushPromises()
    expect(rows()).toEqual(['w^1', 'x^3'])
  })

  it('EntityOverview keeps no row of the last element when a call has two versions', async () => {
    const into = (id: string, version: string) => ({
      target: pkgRef(id),
      calls: 1,
      modules: 1,
      version,
    })
    const from = (id: string) => ({ source: pkgRef(id), calls: 1, modules: 1 })
    const client = serving({
      two: {
        pkg: pkg({
          calls: [into('x', '1'), into('x', '2'), into('y', '1')],
          calledBy: [from('a'), from('a'), from('b')],
        }),
      },
      one: {
        pkg: pkg({
          calls: [into('w', '1'), into('x', '1')],
          calledBy: [from('c'), from('a')],
        }),
      },
    })
    const w = mount(EntityOverview, { props: { client, id: 'two' } })
    const rows = () =>
      w
        .findAll('[data-testid=system-model-calls] table')
        .map((t) => t.findAll('td a').map((a) => a.text()))
    await flushPromises()
    expect(rows()).toEqual([
      ['x', 'x', 'y'],
      ['a', 'a', 'b'],
    ])
    await w.setProps({ id: 'one' })
    await flushPromises()
    expect(rows()).toEqual([
      ['w', 'x'],
      ['c', 'a'],
    ])
  })

  it('EntityOverview keeps no row of the last element when a dependency has two scopes', async () => {
    const dep = (id: string, scope: string) => ({ target: pkgRef(id), scope, range: '^3' })
    const vue = ['peer', 'dev'].map((scope) => dep('pkg:npm/vue', scope))
    const vite = dep('pkg:npm/vite', 'dev')
    const client = serving({
      two: { pkg: pkg({ imports: [], unusedDeps: [...vue, vite] }) },
      one: { pkg: pkg({ imports: [], unusedDeps: [vite, vue[0]!] }) },
    })
    const w = mount(EntityOverview, { props: { client, id: 'two' } })
    const rows = () => w.findAll('[data-testid=system-model-imports] li').map((li) => li.text())
    await flushPromises()
    expect(rows()).toEqual(['vuepeer', 'vuedev', 'vitedev'])
    await w.setProps({ id: 'one' })
    await flushPromises()
    expect(rows()).toEqual(['vitedev', 'vuepeer'])
  })

  it('EntityOverview keeps no row of the last element when two packages share a directory', async () => {
    const npm = block('pkg:npm/both', 'both', 20)
    const cargo = block('pkg:cargo/both-rs', 'both', 10)
    const client = serving({
      two: { level: level({ modules: tree(npm, cargo, block('pkg:npm/c', 'c', 5)) }) },
      one: { level: level({ modules: tree(npm, block('pkg:npm/c', 'c', 50)) }) },
    })
    const w = mount(EntityOverview, { props: { client, id: 'two' } })
    const table = () => w.findAll('table').find((t) => t.text().includes('inside'))!
    const names = () =>
      table()
        .findAll('a')
        .map((a) => a.text())
    await flushPromises()
    expect(table().get('th').text()).toBe('Largest packages inside')
    expect(names()).toEqual(['both', 'both-rs', 'c'])
    await w.setProps({ id: 'one' })
    await flushPromises()
    expect(names()).toEqual(['c', 'both'])
  })

  it('EntityOverview says repos when the blocks are repos', async () => {
    const modules = tree(block('repo:github.com/acme/web', 'web', 10, 'repo'))
    const w = mount(EntityOverview, {
      props: { client: serving({ x: { level: level({ modules }) } }), id: 'x' },
    })
    await flushPromises()
    expect(w.text()).toContain('Largest repos inside')
  })
})

describe('short', () => {
  it('rounds up to 1.0M, not to 1000.0k', () => {
    expect([9_999, 12_345, 999_949, 999_950, 999_999, 1_000_000].map(short)).toEqual([
      (9_999).toLocaleString(),
      '12.3k',
      '999.9k',
      '1.0M',
      '1.0M',
      '1.0M',
    ])
  })
})

describe('<system-model-graph>', () => {
  const draw = async (attrs: Record<string, string>) => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/view/g.json')
        ? new Response(JSON.stringify({ nodes: [], edges: [] }))
        : new Response('', { status: 404 }),
    )
    await import('../src/element/system-model-graph.ts')
    const el = document.createElement('system-model-graph')
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    document.body.append(el)
    await vi.waitFor(() => expect(el.querySelector('p.sm-graph-loading')).toBeNull())
    return el
  }
  afterEach(() => vi.unstubAllGlobals())

  it('follows a theme switch of the page', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const el = await draw({ data: 'http://host/data', graph: 'g' })
    const theme = () => el.querySelector<HTMLElement>('.stub-canvas')?.dataset.theme
    expect(theme()).toBe('light')
    document.documentElement.dataset.theme = 'dark'
    await vi.waitFor(() => expect(theme()).toBe('dark'))
    document.documentElement.dataset.theme = 'light'
    await vi.waitFor(() => expect(theme()).toBe('light'))
    // The element's own observer: the palette and Vue have others, with other filters.
    const own = observe.mock.calls.findIndex(([, o]) => o?.attributeFilter?.join() === 'data-theme')
    el.remove()
    await flushPromises()
    expect(disconnect.mock.contexts).toContain(observe.mock.contexts[own])
  })

  it.each([
    ['300', '300px'],
    ['300px', '300px'],
    ['', '480px'],
    ['tall', '480px'],
    ['-5', '480px'],
  ])('height="%s" draws %s high', async (height, drawn) => {
    const el = await draw({ data: 'http://host/data', graph: 'g', height })
    expect(el.querySelector<HTMLElement>('.sm-graph')?.style.height).toBe(drawn)
  })

  it('reads from the site root when data is empty', async () => {
    const el = await draw({ data: '', graph: 'g' })
    expect(el.querySelector('.stub-canvas')).not.toBeNull()
  })

  it('says that the data attribute is missing', async () => {
    const el = await draw({ graph: 'g' })
    expect(el.textContent).toBe('Graph unavailable: the element needs a data attribute')
  })
})
