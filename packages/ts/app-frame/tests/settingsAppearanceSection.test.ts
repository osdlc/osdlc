/**
 * Settings > Appearance: light/dark mode comes first, above every colour choice,
 * and no contrast axis is offered.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { computed, createApp, defineComponent, h, ref, type App } from 'vue'
import SettingsAppearanceSection from '../app/components/SettingsAppearanceSection.vue'

const globals = globalThis as Record<string, unknown>

let app: App | null = null
afterEach(() => {
  app?.unmount()
  app = null
  delete globals.useAppearance
  delete globals.computed
})

function mountSection(): HTMLElement {
  globals.computed = computed
  globals.useAppearance = () => ({
    themes: ref([{ id: 'platinum', label: 'Platinum', description: 'Light.' }]),
    theme: ref('platinum'),
    resolvedMode: ref('light'),
    flatColor: ref('hi'),
    isDark: ref(false),
    setTheme: () => {},
    setMode: () => {},
    setFlatColor: () => {},
  })
  const host = document.createElement('div')
  app = createApp(SettingsAppearanceSection)
  app.component(
    'SettingsControlRow',
    defineComponent({
      props: { axis: String },
      setup: (p) => () => h('div', { 'data-axis': p.axis }),
    }),
  )
  app.component('UIcon', defineComponent({ setup: () => () => h('i') }))
  app.mount(host)
  return host
}

describe('SettingsAppearanceSection', () => {
  test('the mode control precedes the theme cards', () => {
    const host = mountSection()
    const mode = host.querySelector('[data-axis="mode"]')!
    const themes = host.querySelector('[data-settings-theme-grid]')!
    expect(mode.compareDocumentPosition(themes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(host.querySelector('.settings-pane')!.firstElementChild).toBe(mode)
  })

  test('offers no contrast axis', () => {
    expect(mountSection().querySelector('[data-axis="contrast"]')).toBeNull()
  })
})
