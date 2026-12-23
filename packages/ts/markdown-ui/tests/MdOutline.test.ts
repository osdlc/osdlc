import { afterEach, expect, test } from 'vitest'
import { createApp, h, type App } from 'vue'

import MdOutline from '../app/components/MdOutline.vue'
import type { MdOutlineEntry } from '../app/utils/mdOutlineTypes'

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mount(entries: MdOutlineEntry[], onSelect: (entry: MdOutlineEntry) => void): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(MdOutline, { entries, onSelect }) })
  app.component('DsEmptyState', {
    props: ['title'],
    render(this: { title: string }) {
      return h('p', { 'data-testid': 'md-outline-empty' }, this.title)
    },
  })
  app.mount(host)
  mounted = { app, host }
  return host
}

test('shows an empty state for a document with no headings', () => {
  const host = mount([], () => {})
  expect(host.querySelector('[data-testid="md-outline-empty"]')?.textContent).toBe('No headings')
})

test('lists a button per heading, indented by depth, and emits the clicked entry', () => {
  const entries: MdOutlineEntry[] = [
    { depth: 1, text: 'Top', line: 1 },
    { depth: 3, text: 'Deep', line: 9 },
  ]
  const selected: MdOutlineEntry[] = []
  const host = mount(entries, (entry) => selected.push(entry))
  const buttons = host.querySelectorAll<HTMLButtonElement>('[data-testid="md-outline-entry"]')
  expect(buttons).toHaveLength(2)
  expect(buttons[0]!.style.paddingLeft).toBe('6px')
  expect(buttons[1]!.style.paddingLeft).toBe('30px')
  buttons[1]!.click()
  expect(selected).toEqual([entries[1]])
})
