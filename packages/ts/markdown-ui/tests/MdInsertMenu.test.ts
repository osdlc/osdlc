import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import type { EditorCommand } from '@osdlc/markdown-editor'

vi.mock('@osdlc/ui/app/components/DsMenu.vue', () => ({
  default: {
    props: ['groups'],
    emits: ['select'],
    render(this: {
      groups: { items: { key: string; label: string; disabled?: boolean }[] }[]
      $emit: (e: string, k: string) => void
    }) {
      return h(
        'div',
        this.groups.flatMap((g) =>
          g.items.map((item) =>
            h(
              'button',
              {
                'data-key': item.key,
                disabled: item.disabled,
                onClick: () => this.$emit('select', item.key),
              },
              item.label,
            ),
          ),
        ),
      )
    },
  },
}))

import MdInsertMenu from '../app/components/MdInsertMenu.vue'
import type { MarkdownProvider } from '../app/utils/mdTypes'

const globals = globalThis as Record<string, unknown>
const commands = [
  { id: 'insert.table', label: 'Table', group: 'insert' },
  { id: 'insert.attachment', label: 'Attachment', group: 'insert' },
  { id: 'format.bold', label: 'Bold', group: 'format' },
] as unknown as EditorCommand[]

const baseProvider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (t: string) => ({ kind: 'missing', display: t }),
  assetUrl: () => null,
} as unknown as MarkdownProvider

let mounted: { app: App; host: HTMLElement } | null = null
beforeEach(() => {
  globals.useDsOs = () => ({ os: ref('mac') })
})
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  delete globals.useDsOs
})

function mount(props: Record<string, unknown>): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdInsertMenu, { commands, run: () => true, ...props } as never),
  })
  app.mount(host)
  mounted = { app, host }
  return host
}

const keys = (host: HTMLElement) =>
  [...host.querySelectorAll('[data-key]')].map((b) => b.getAttribute('data-key'))

test('lists only the insert-group commands, and hides attachment without saveAttachment', () => {
  expect(keys(mount({ provider: baseProvider }))).toEqual(['insert.table'])
})

test('shows the attachment row when the provider can save one', () => {
  const provider = { ...baseProvider, saveAttachment: async () => 'a.png' } as MarkdownProvider
  expect(keys(mount({ provider }))).toEqual(['insert.table', 'insert.attachment'])
})

test('a click runs the command and emits select with its id', () => {
  const run = vi.fn(() => true)
  const onSelect = vi.fn()
  const host = mount({ run, onSelect })
  host.querySelector<HTMLButtonElement>('[data-key="insert.table"]')!.click()
  expect(run).toHaveBeenCalledWith('insert.table')
  expect(onSelect).toHaveBeenCalledWith('insert.table')
})

test('a disabled command greys out its row', () => {
  const host = mount({ states: { 'insert.table': { active: false, enabled: false } } })
  expect(host.querySelector<HTMLButtonElement>('[data-key="insert.table"]')!.disabled).toBe(true)
})

test('says there is nothing to insert when the catalogue has no insert group', () => {
  const host = mount({ commands: [commands[2]!] })
  expect(host.textContent).toContain('Nothing to insert yet.')
})
