import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Colors, type ICanvasContent } from '@osdlc/json-canvas-core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type App, createApp, nextTick } from 'vue'
import JsonCanvas from '../../../src/components/Canvas/index.vue'

// Read from disk: Vitest turns every CSS import, `?raw` too, into ''.
const stylesheet = readFileSync(resolve(import.meta.dirname, '../../../src/index.css'), 'utf8')

/**
 * How `drawEdges` paints: the colours it gives paths, arrowheads and labels
 * have to survive the package's own stylesheet, and a redraw must keep the
 * selected edge looking selected.
 *
 * The real `index.css` is loaded, because the bugs here are cascade bugs: a
 * presentation attribute loses to any stylesheet rule.
 */

const RED = Colors['1']

let style: HTMLStyleElement
let mounted: { app: App; host: HTMLElement } | null = null

beforeAll(() => {
  style = document.createElement('style')
  style.textContent = stylesheet
  document.head.appendChild(style)
  // jsdom implements no SVG layout; labels size their background from this.
  ;(SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () =>
    ({ x: 0, y: 0, width: 40, height: 12 }) as DOMRect
})

afterAll(() => {
  style.remove()
  delete (SVGElement.prototype as unknown as { getBBox?: unknown }).getBBox
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mount(canvasContent: ICanvasContent) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(JsonCanvas, { canvasContent: structuredClone(canvasContent) })
  app.mount(host)
  mounted = { app, host }
  return { host }
}

const nodes: ICanvasContent['nodes'] = [
  { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 100, text: 'A' },
  { id: 'b', type: 'text', x: 300, y: 0, width: 200, height: 100, text: 'B' },
]

describe('edge colours', () => {
  it("an arrowhead takes its edge's colour", async () => {
    const { host } = mount({
      nodes,
      edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', color: '1' }],
    })
    await nextTick()

    const path = host.querySelector('.vjc-edge-paths path')!
    const markerId = path.getAttribute('marker-end')!.match(/#([^)]+)/)![1]!
    const polygon = host.querySelector(`[id="${markerId}"] polygon`)!
    expect(polygon.getAttribute('fill')).toBe(RED)
  })

  it("an uncoloured edge's arrowhead follows the theme's ui colour", async () => {
    const { host } = mount({
      nodes,
      edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b' }],
    })
    await nextTick()

    const path = host.querySelector('.vjc-edge-paths path')!
    const markerId = path.getAttribute('marker-end')!.match(/#([^)]+)/)![1]!
    const polygon = host.querySelector<SVGElement>(`[id="${markerId}"] polygon`)!
    // The variable itself, not its value when the marker was made: a theme
    // switch does not redraw the edges.
    expect(polygon.getAttribute('fill')).toBe('var(--vjc-color-ui-3)')
  })

  it('each board on a page draws its arrowheads from its own markers', async () => {
    const content: ICanvasContent = {
      nodes,
      edges: [
        { id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b' },
        { id: 'f', fromNode: 'b', fromSide: 'left', toNode: 'a', color: '1' },
      ],
    }
    const first = mount(content)
    const secondHost = document.createElement('div')
    document.body.appendChild(secondHost)
    const second = createApp(JsonCanvas, { canvasContent: structuredClone(content) })
    second.mount(secondHost)
    try {
      await nextTick()
      // A marker is resolved by document-wide id. One board pointing at the
      // other's would take that board's theme, and lose its arrowheads
      // whenever that board redraws.
      for (const host of [first.host, secondHost]) {
        for (const path of host.querySelectorAll('.vjc-edge-paths path')) {
          const markerId = path.getAttribute('marker-end')!.match(/#([^)]+)/)![1]!
          expect(document.querySelectorAll(`[id="${markerId}"]`).length).toBe(1)
          expect(host.querySelector(`[id="${markerId}"]`)).not.toBeNull()
        }
      }
    } finally {
      second.unmount()
      secondHost.remove()
    }
  })

  it("a label takes its edge's colour", async () => {
    const { host } = mount({
      nodes,
      edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', color: '1', label: 'x' }],
    })
    await nextTick()

    const label = host.querySelector('.vjc-edge-labels .vjc-edge-label')!
    expect(getComputedStyle(label).fill).toBe(RED)
  })
})

describe('a label drawn while the board is hidden', () => {
  it('gets its background when the board is shown', async () => {
    let shown = () => {}
    const originalObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        shown = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    // An element that is not displayed measures as an empty box.
    const svg = SVGElement.prototype as unknown as { getBBox: () => DOMRect }
    const originalBBox = svg.getBBox
    svg.getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect
    try {
      const { host } = mount({
        nodes,
        edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'x' }],
      })
      await nextTick()
      // The background of a 40 wide label, with 4 on each side.
      const width = () => host.querySelector('.vjc-edge-label-bg')!.getAttribute('width')
      expect(width()).toBe('8')

      // A board the reader zoomed is not fitted again, and still needs its labels.
      host.querySelector<HTMLButtonElement>('button[title^="Zoom in"]')!.click()
      svg.getBBox = originalBBox
      shown()
      expect(width()).toBe('48')

      const drawn = host.querySelector('.vjc-edge-label-bg')
      shown()
      expect(host.querySelector('.vjc-edge-label-bg')).toBe(drawn)
    } finally {
      svg.getBBox = originalBBox
      globalThis.ResizeObserver = originalObserver
    }
  })
})

describe('the selected edge', () => {
  it('stays highlighted through a redraw', async () => {
    const { host } = mount({
      nodes,
      edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b' }],
    })
    await nextTick()
    host
      .querySelector('.vjc-edge-paths path')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(host.querySelector('.vjc-edge-paths path')!.classList.contains('is-selected')).toBe(true)

    // Editing the edge redraws every path.
    host.querySelector<HTMLButtonElement>('.edit-panel button[title="Red"]')!.click()
    await nextTick()

    const path = host.querySelector('.vjc-edge-paths path')!
    expect(path.getAttribute('stroke')).toBe(RED)
    expect(path.classList.contains('is-selected')).toBe(true)
  })
})

describe('the edge highlight', () => {
  const BOARD: ICanvasContent = {
    nodes,
    edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b' }],
  }
  const highlighted = (host: HTMLElement) =>
    host.querySelector('.vjc-edge-paths path')!.classList.contains('is-selected')

  async function mountWithEdgeSelected() {
    const { host } = mount(BOARD)
    await nextTick()
    host
      .querySelector('.vjc-edge-paths path')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(highlighted(host)).toBe(true)
    return host
  }

  it('ends when a right-click selects a node', async () => {
    const host = await mountWithEdgeSelected()
    host
      .querySelector('#a')!
      .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }))
    expect(highlighted(host)).toBe(false)
  })

  it('ends when Ctrl+A selects the nodes', async () => {
    const host = await mountWithEdgeSelected()
    host.querySelector<HTMLElement>('.vjc-canvas-container')!.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))
    expect(highlighted(host)).toBe(false)
  })
})

describe('marker ids', () => {
  it('can be named in a url() whatever the edge colour is written like', async () => {
    const { host } = mount({
      nodes,
      edges: [{ id: 'e', fromNode: 'a', toNode: 'b', color: 'rgb(1, 2, 3)' }],
    })
    await nextTick()

    const end = host.querySelector('.vjc-edge-paths path')!.getAttribute('marker-end')!
    // An unquoted url() ends at the first parenthesis and holds no space or quote.
    const id = end.match(/^url\(#([\w-]+)\)$/)?.[1]
    expect(id).toBeDefined()
    expect(host.querySelector(`#${id} polygon`)!.getAttribute('fill')).toBe('rgb(1, 2, 3)')
  })
})

describe('the stylesheet', () => {
  /**
   * The value a browser would use. jsdom applies matching rules in source
   * order, whatever their specificity. The selectors in question hold classes
   * and tags only.
   */
  function winning(el: Element, property: string): string | undefined {
    const specificity = (selector: string) =>
      (selector.match(/\./g) ?? []).length * 100 + (selector.match(/(^|\s)[a-z]/g) ?? []).length
    return [...style.sheet!.cssRules]
      .filter((rule): rule is CSSStyleRule => 'selectorText' in rule)
      .filter((rule) => !rule.selectorText.includes(':') && el.matches(rule.selectorText))
      .filter((rule) => rule.style.getPropertyValue(property) !== '')
      .sort((a, b) => specificity(a.selectorText) - specificity(b.selectorText))
      .at(-1)
      ?.style.getPropertyValue(property)
  }

  it('declares every variable that the package reads', () => {
    const src = resolve(import.meta.dirname, '../../../src')
    const sources = globSync('**/*.{vue,css}', { cwd: src }).map((file) =>
      readFileSync(resolve(src, file), 'utf8'),
    )
    const read = sources.flatMap((source) =>
      [...source.matchAll(/var\((--vjc-[\w-]+)/g)].map((m) => m[1]!),
    )
    const declared = new Set([...stylesheet.matchAll(/(--vjc-[\w-]+):/g)].map((m) => m[1]!))
    expect(read.length).toBeGreaterThan(0)
    expect(read.filter((name) => !declared.has(name))).toEqual([])
  })

  it('draws the edge draft in its own style, not as a finished edge', () => {
    mount({ nodes, edges: [] })
    const draft = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    draft.setAttribute('class', 'vjc-edge-draft')
    document.querySelector('.vjc-edges')!.appendChild(draft)

    expect(winning(draft, 'pointer-events')).toBe('none')
  })

  it('has rules for the toolbar button, which outrank those for every button', () => {
    const { host } = mount({ nodes, edges: [] })
    const button = host.querySelector('.vjc-toolbar button')!
    expect(winning(button, 'display')).toBe('flex')
    expect(winning(button, 'padding')).toBe('8px 12px')
  })
})
