// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { createApp, defineComponent, h, ref } from 'vue'

import { chordHint, matchBinding, resolveChord, type ChordSpec } from '@osdlc/keybindings'
import { useKeybindings } from '@osdlc/keybindings/vue'

test('the Vue quick start: a chord opens, a plain key searches, and Escape closes', () => {
  const open = ref(false)
  const App = defineComponent(() => {
    useKeybindings(
      [
        { chord: 'mod+k', run: () => (open.value = !open.value) },
        { chord: '/', run: () => (open.value = true) },
        { chord: 'esc', when: 'dialogOpen', inTextField: true, run: () => (open.value = false) },
      ],
      { lookup: (key) => (key === 'dialogOpen' ? open.value : undefined) },
    )
    return () => h('p', open.value ? 'open' : 'closed')
  })
  const app = createApp(App)
  app.mount(document.createElement('div'))
  const press = (key: string, init: KeyboardEventInit = {}) =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    )

  press('k', { ctrlKey: true })
  expect(open.value).toBe(true)
  press('Escape')
  expect(open.value).toBe(false)
  press('/')
  expect(open.value).toBe(true)
  app.unmount()
})

test('without a framework', () => {
  const log: string[] = []
  const bindings = [
    { chord: 'mod+s', run: () => log.push('save') },
    { chord: '?', run: () => log.push('help') },
  ]
  const onKeydown = (event: KeyboardEvent) => {
    const binding = matchBinding(event, bindings)
    if (!binding) return
    event.preventDefault()
    binding.run()
  }
  document.addEventListener('keydown', onKeydown)
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }),
  )
  document.removeEventListener('keydown', onKeydown)
  expect(log).toEqual(['help'])
})

test('a chord per system, and its label', () => {
  const closeTab: ChordSpec = { desktop: 'mod+w', web: { default: 'alt+w', mac: 'ctrl+w' } }
  const chord = resolveChord(closeTab, { runtime: 'web', os: 'mac' })
  expect(chord && chordHint(chord, 'mac')).toBe('⌃W')
  expect(chordHint('mod+shift+p', 'windows')).toBe('Ctrl+Shift+P')
})
