import { afterEach, expect, test } from 'vitest'
import { createApp, h, type App } from 'vue'

import MdModeToggle from '../app/components/MdModeToggle.vue'
import type { MdMode } from '../app/utils/mdTypes'

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mount(
  props: { modelValue: MdMode; modes?: MdMode[]; disabled?: Partial<Record<MdMode, string>> },
  onChange: (mode: MdMode) => void,
): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdModeToggle, { ...props, 'onUpdate:modelValue': onChange }),
  })
  app.component('UIcon', { render: () => h('i') })
  app.mount(host)
  mounted = { app, host }
  return host
}

const button = (host: HTMLElement, mode: string) =>
  host.querySelector<HTMLButtonElement>(`[data-mode="${mode}"]`)!

test('offers the three modes and marks the current one pressed', () => {
  const host = mount({ modelValue: 'live' }, () => {})
  expect([...host.querySelectorAll('[data-mode]')].map((b) => b.getAttribute('data-mode'))).toEqual(
    ['read', 'live', 'source'],
  )
  expect(button(host, 'live').getAttribute('aria-pressed')).toBe('true')
  expect(button(host, 'read').getAttribute('aria-pressed')).toBe('false')
})

test('a click on another mode emits it, and a click on the current mode does not', () => {
  const seen: MdMode[] = []
  const host = mount({ modelValue: 'live' }, (mode) => seen.push(mode))
  button(host, 'live').click()
  button(host, 'source').click()
  expect(seen).toEqual(['source'])
})

test('a disabled mode shows its reason and cannot be chosen', () => {
  const seen: MdMode[] = []
  const host = mount({ modelValue: 'read', disabled: { live: 'File too large' } }, (mode) =>
    seen.push(mode),
  )
  expect(button(host, 'live').disabled).toBe(true)
  expect(button(host, 'live').title).toBe('File too large')
  button(host, 'live').click()
  expect(seen).toEqual([])
})

test('the modes prop limits and orders the buttons', () => {
  const host = mount({ modelValue: 'read', modes: ['source', 'read'] }, () => {})
  expect([...host.querySelectorAll('[data-mode]')].map((b) => b.getAttribute('data-mode'))).toEqual(
    ['source', 'read'],
  )
})
