// Composables and the headless entry. The appearance defaults need a Nuxt app only for state, and
// the chord helpers need no Nuxt at all.
import { expect, test } from 'vitest'
import { createApp, h, nextTick } from 'vue'

import DsDataState from '@osdlc/ui/app/components/DsDataState.vue'
import { DS_APPEARANCE_DEFAULTS } from '@osdlc/ui/app/composables/useAppearance'
import { useDataState } from '@osdlc/ui/app/composables/useDataState'
import { matchChord, parseChord } from '@osdlc/ui/src/index.ts'

test('the default theme is the one that sets no data-theme', () => {
  expect(DS_APPEARANCE_DEFAULTS.theme).toBe('default')
})

test('a chord parses and matches a key event', () => {
  expect(parseChord('mod+shift+n')).toMatchObject({ key: 'n', mod: true, shift: true })
  const event = new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true })
  expect(matchChord(event, 'mod+shift+n', 'linux')).toBe(true)
})

test('a refresh keeps the content that DsDataState shows', async () => {
  const answers: ((notes: string) => void)[] = []
  let refresh = () => Promise.resolve()
  const app = createApp({
    setup() {
      const { data, status, error, load } = useDataState(
        () => new Promise<string>((answer) => answers.push(answer)),
      )
      refresh = load
      return () =>
        h(DsDataState, { status: status.value, error: error.value, onRetry: load }, () =>
          h('input', { 'aria-label': data.value }),
        )
    },
  })
  const host = document.createElement('div')
  app.mount(host)
  expect(host.textContent).toContain('Loading')

  answers[0]!('first')
  await new Promise((done) => setTimeout(done))
  const field = host.querySelector('input')!
  field.value = 'half typed'

  const refreshed = refresh()
  await nextTick()
  expect(host.querySelector('input')).toBe(field)

  answers[1]!('second')
  await refreshed
  await nextTick()
  expect(host.querySelector('input')).toBe(field)
  expect(field.value).toBe('half typed')
  expect(field.getAttribute('aria-label')).toBe('second')
  app.unmount()
})
