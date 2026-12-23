import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import type { EditorAnchors, EditorCommand } from '@osdlc/markdown-editor'

vi.mock('@osdlc/ui/app/components/DsIconButton.vue', () => ({
  default: {
    inheritAttrs: true,
    props: ['icon', 'ariaLabel', 'title'],
    render(this: { ariaLabel: string }) {
      return h('button', { 'aria-label': this.ariaLabel })
    },
  },
}))

import MdBubbleMenu from '../app/components/MdBubbleMenu.vue'
import type { MdMode } from '../app/utils/mdTypes'

const globals = globalThis as Record<string, unknown>
const rect = { top: 100, left: 50, bottom: 120, right: 150, width: 100, height: 20 }
const commands = [
  { id: 'format.bold', label: 'Bold', icon: 'i-lucide-bold' },
  { id: 'format.italic', label: 'Italic' },
  { id: 'heading.1', label: 'Heading 1' },
] as unknown as EditorCommand[]

function anchors(selection: boolean): EditorAnchors {
  return {
    selection: selection ? { from: 0, to: 3 } : null,
    rects: { selection: selection ? rect : null },
  } as unknown as EditorAnchors
}

let mounted: { app: App; host: HTMLElement } | null = null
beforeEach(() => {
  globals.useDsOs = () => ({ os: ref('mac') })
})
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  delete globals.useDsOs
  document.body.innerHTML = ''
})

function mount(props: {
  anchors: EditorAnchors | null
  mode: MdMode
  run?: (id: string) => boolean
  states?: Record<string, { active: boolean; enabled: boolean }>
}): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdBubbleMenu, { commands, states: {}, run: () => true, ...props } as never),
  })
  app.mount(host)
  mounted = { app, host }
}

const strip = () => document.querySelector('[data-testid="md-bubble-menu"]')

test('shows the strip in live mode over a selection, with only the commands the catalogue has', () => {
  mount({ anchors: anchors(true), mode: 'live' })
  expect(strip()).not.toBeNull()
  expect(strip()?.getAttribute('role')).toBe('toolbar')
  expect([...strip()!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(
    ['Bold', 'Italic'],
  )
})

test('hides in source mode, with no selection, and with no anchors', () => {
  mount({ anchors: anchors(true), mode: 'source' })
  expect(strip()).toBeNull()
  mounted!.app.unmount()
  mount({ anchors: anchors(false), mode: 'live' })
  expect(strip()).toBeNull()
  mounted!.app.unmount()
  mount({ anchors: null, mode: 'live' })
  expect(strip()).toBeNull()
})

test('a mousedown on the strip is cancelled so the selection keeps focus', () => {
  mount({ anchors: anchors(true), mode: 'live' })
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  strip()!.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
})
