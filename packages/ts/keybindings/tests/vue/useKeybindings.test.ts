// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'

import { useKeybindings, type RunnableKeybinding } from '../../src/vue/index.ts'
import { mount, press } from './mount.ts'

const run = vi.fn()
let unmount = () => {}
beforeEach(() => run.mockClear())
afterEach(() => unmount())

function setup(...args: Parameters<typeof useKeybindings>) {
  const mounted = mount(
    defineComponent(() => {
      useKeybindings(...args)
      return () => h('input')
    }),
  )
  unmount = mounted.unmount
  return mounted.host.querySelector('input')!
}

test('runs the binding with the event, and stops the browser from acting on it', () => {
  setup([{ chord: 'mod+k', run }])
  const event = press(document.body, 'k', { ctrlKey: true })
  expect(run).toHaveBeenCalledExactlyOnceWith(event)
  expect(event.defaultPrevented).toBe(true)
  expect(press(document.body, 'j', { ctrlKey: true }).defaultPrevented).toBe(false)
})

test('stops listening when the component unmounts', () => {
  setup([{ chord: '/', run }])
  unmount()
  unmount = () => {}
  press(document.body, '/')
  expect(run).not.toHaveBeenCalled()
})

test('a plain key stays text in an input, also inside a shadow root', () => {
  const input = setup([{ chord: '/', run }])
  const host = document.createElement('div')
  input.after(host)
  const inner = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'))
  expect(press(input, '/').defaultPrevented).toBe(false)
  expect(press(inner, '/').defaultPrevented).toBe(false)
  expect(run).not.toHaveBeenCalled()
  press(host, '/')
  expect(run).toHaveBeenCalledOnce()
})

test('reads its bindings and options at each press', () => {
  const bindings = ref<RunnableKeybinding[]>([])
  const enabled = ref(true)
  const platform = ref<'mac' | 'windows'>('mac')
  let mode = 'view'
  setup(bindings, { enabled, platform, lookup: () => mode })
  const pressed = () => press(document.body, 'e', { metaKey: true }).defaultPrevented

  expect(pressed()).toBe(false)
  bindings.value = [{ chord: 'mod+e', when: "mode == 'edit'", run }]
  expect(pressed()).toBe(false)
  mode = 'edit'
  expect(pressed()).toBe(true)
  platform.value = 'windows'
  expect(pressed()).toBe(false)
  platform.value = 'mac'
  enabled.value = false
  expect(pressed()).toBe(false)
})

test('of two components with the same chord, the one mounted first takes it', () => {
  setup([{ chord: 'mod+k', run }])
  const later = vi.fn()
  const second = mount(
    defineComponent(() => {
      useKeybindings([{ chord: 'mod+k', run: later }])
      return () => null
    }),
  )
  press(document.body, 'k', { ctrlKey: true })
  second.unmount()
  expect(run).toHaveBeenCalledOnce()
  expect(later).not.toHaveBeenCalled()
})
