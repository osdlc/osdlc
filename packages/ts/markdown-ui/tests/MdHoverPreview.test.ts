import { afterEach, expect, test, vi } from 'vitest'
import { createApp, h, ref, type App } from 'vue'

vi.mock('../app/components/MdViewer.vue', () => ({
  __esModule: true,
  default: {
    props: ['body'],
    render(this: { body: string }) {
      return h('div', { 'data-testid': 'viewer' }, this.body)
    },
  },
}))

import MdHoverPreview from '../app/components/MdHoverPreview.vue'
import type { MarkdownProvider } from '../app/utils/mdTypes'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function provider(loadNote?: MarkdownProvider['loadNote']): MarkdownProvider {
  return {
    searchNotes: async () => [],
    searchTags: async () => [],
    resolveLink: (t: string) => ({ kind: 'missing', display: t }),
    assetUrl: () => null,
    loadNote,
  } as unknown as MarkdownProvider
}

function link(): HTMLElement {
  const el = document.createElement('a')
  document.body.appendChild(el)
  el.getBoundingClientRect = () =>
    ({ top: 10, left: 10, bottom: 30, right: 60, width: 50, height: 20 }) as DOMRect
  return el
}

const noteTarget = (el: HTMLElement, path = 'notes/Alpha.md') => ({
  resolution: { kind: 'note', path, display: 'Alpha' },
  el,
})

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  document.body.innerHTML = ''
})

function mount(p: MarkdownProvider, target: ReturnType<typeof ref<unknown>>): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdHoverPreview, { provider: p, target: target.value as never }),
  })
  app.mount(host)
  mounted = { app, host }
}

const card = () => document.querySelector('[data-testid="md-hover-preview"]')

test('shows the previewed note after the hover delay, titled by its file name', async () => {
  const loadNote = vi.fn(async () => ({ body: 'Alpha body', frontmatterYaml: '' }))
  const target = ref<unknown>(null)
  mount(provider(loadNote), target)
  target.value = noteTarget(link())
  await sleep(100)
  expect(card()).toBeNull()
  await sleep(500)
  expect(loadNote).toHaveBeenCalledWith('notes/Alpha.md')
  expect(card()?.getAttribute('role')).toBe('tooltip')
  expect(document.querySelector('[data-testid="md-hover-preview-title"]')?.textContent).toContain(
    'Alpha',
  )
  expect(document.querySelector('[data-testid="viewer"]')?.textContent).toBe('Alpha body')
})

test('hides when the pointer leaves the link', async () => {
  const target = ref<unknown>(null)
  mount(
    provider(async () => ({ body: 'x', frontmatterYaml: '' })),
    target,
  )
  target.value = noteTarget(link())
  await sleep(500)
  expect(card()).not.toBeNull()
  target.value = null
  await sleep(20)
  expect(card()).toBeNull()
})

test('does nothing when the provider cannot load notes', async () => {
  const target = ref<unknown>(null)
  mount(provider(undefined), target)
  target.value = noteTarget(link())
  await sleep(500)
  expect(card()).toBeNull()
})
