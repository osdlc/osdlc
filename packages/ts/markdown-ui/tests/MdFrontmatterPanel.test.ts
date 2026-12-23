import { afterEach, expect, test } from 'vitest'
import { createApp, h, type App } from 'vue'

import MdFrontmatterPanel from '../app/components/MdFrontmatterPanel.vue'

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mount(props: Record<string, unknown>, slots?: Record<string, () => unknown>): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(MdFrontmatterPanel, props, slots as never) })
  app.component('UIcon', { render: () => h('i') })
  app.mount(host)
  mounted = { app, host }
  return host
}

const YAML = 'title: Plan\ncount: 3\ntags: [a, b]\n'

test('is collapsed at first and shows the property count', () => {
  const host = mount({ frontmatter: YAML })
  expect(host.querySelector('button')?.textContent).toContain('Properties')
  expect(host.querySelector('button')?.textContent).toContain('(3)')
  expect(host.querySelector('[data-property]')).toBeNull()
})

test('a click opens it and lists each property by kind', async () => {
  const host = mount({ frontmatter: YAML })
  host.querySelector('button')!.click()
  await Promise.resolve()
  const rows = [...host.querySelectorAll('[data-property]')]
  expect(rows.map((r) => r.getAttribute('data-property'))).toEqual(['title', 'count', 'tags'])
  expect(rows[0]!.textContent).toContain('Plan')
  expect(rows[2]!.getAttribute('data-kind')).toBe('list')
  expect(rows[2]!.textContent).toContain('a, b')
})

test('says so when the note has no properties', () => {
  const host = mount({ frontmatter: '', defaultOpen: true })
  expect(host.textContent).toContain('This note has no properties.')
  expect(host.querySelector('button')?.textContent).toContain('(0)')
})

test('the default slot replaces the body and gets the rows', () => {
  const host = mount(
    { frontmatter: YAML, defaultOpen: true },
    {
      default: () => h('p', { 'data-testid': 'custom' }, 'custom'),
    },
  )
  expect(host.querySelector('[data-testid="custom"]')).not.toBeNull()
  expect(host.querySelector('[data-property]')).toBeNull()
})
