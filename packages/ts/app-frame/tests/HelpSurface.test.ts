/**
 * The manual's contents tree: every chapter open on mount, and a page opens
 * by click or by Enter, with the arrow keys moving between rows.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import {
  docAddress,
  findDoc,
  firstDoc,
  registerDoc,
  resetDocs,
  useDocChapters,
} from '../app/composables/useDocs'
import HelpSurface from '../app/components/HelpSurface.vue'
import NodeTreePane from '../app/components/NodeTreePane.vue'

vi.mock('@osdlc/markdown-render-vue', () => ({
  MarkdownRender: defineComponent({ setup: () => () => h('div') }),
  provideNoteSource: () => {},
}))

// jsdom has no scroller, and the pane calls this straight after focusing.
if (!('scrollIntoView' in Element.prototype)) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: () => {}, writable: true })
}

// Nuxt auto-imports reach the SFC as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = { useDocChapters, findDoc, firstDoc, docAddress }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

const frames = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()))
}

interface Mounted {
  host: HTMLElement
  queries: Record<string, string>[]
  app: App
}

let mounted: Mounted | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
  registerDoc('alpha', 'Alpha', { id: 'one', title: 'One', source: () => '# One' })
  registerDoc('alpha', 'Alpha', { id: 'two', title: 'Two', source: () => '# Two' })
  registerDoc('beta', 'Beta', { id: 'three', title: 'Three', source: () => '# Three' })
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  resetDocs()
  for (const name of Object.keys(autoImports)) delete globals[name]
})

async function mount(): Promise<Mounted> {
  const host = document.createElement('div')
  document.body.append(host)
  const queries: Record<string, string>[] = []
  const app = createApp({
    render: () =>
      h(HelpSurface, {
        query: {},
        'onUpdate:query': (value: Record<string, string>) => queries.push(value),
      }),
  })
  app.component('NodeTreePane', NodeTreePane)
  app.component('DsEmptyState', { render: () => h('div') })
  app.component('ClientOnly', { render: () => h('div') })
  app.mount(host)
  await settle()
  mounted = { host, queries, app }
  return mounted
}

const rowsOf = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-node-row]')]

function rowEl(host: HTMLElement, address: string): HTMLElement {
  const row = rowsOf(host).find((el) => el.dataset['nodeAddress'] === address)
  if (!row) throw new Error(`no row for ${address}`)
  return row
}

const bodyOf = (row: HTMLElement) => row.querySelector<HTMLButtonElement>('[data-node-focus]')!

const focusedAddress = () =>
  (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-node-row]')?.dataset[
    'nodeAddress'
  ]

/**
 * Enter as a browser delivers it to a focused `<button>`: the keydown, then,
 * unless a handler prevented it, the native click. jsdom has no such default
 * action, so the click is dispatched here.
 */
function pressEnter(el: HTMLElement): void {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  el.dispatchEvent(event)
  if (!event.defaultPrevented && el instanceof HTMLButtonElement) el.click()
}

describe('HelpSurface', () => {
  test('mounts with two chapters, every chapter expanded', async () => {
    const { host } = await mount()
    expect(rowsOf(host).map((el) => el.dataset['nodeAddress'])).toEqual([
      'chapter:alpha',
      'alpha/one',
      'alpha/two',
      'chapter:beta',
      'beta/three',
    ])
    expect(rowEl(host, 'chapter:alpha').dataset['nodeExpanded']).toBe('true')
    expect(rowEl(host, 'chapter:beta').dataset['nodeExpanded']).toBe('true')
    expect(host.querySelector('[role="tree"]')!.getAttribute('aria-label')).toBe('Manual contents')
  })

  test('a click on a page row opens that page', async () => {
    const { host, queries } = await mount()
    bodyOf(rowEl(host, 'beta/three')).click()
    expect(queries).toEqual([{ doc: 'beta/three' }])
  })

  test('Enter on a focused page row opens that page', async () => {
    const { host, queries } = await mount()
    const body = bodyOf(rowEl(host, 'alpha/two'))
    body.focus()
    expect(focusedAddress()).toBe('alpha/two')
    pressEnter(body)
    expect(queries).toEqual([{ doc: 'alpha/two' }])
  })

  test('ArrowDown moves focus to the next row', async () => {
    const { host, queries } = await mount()
    bodyOf(rowEl(host, 'alpha/one')).focus()
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    )
    await frames(2)
    expect(focusedAddress()).toBe('alpha/two')
    expect(queries).toEqual([])
  })
})
