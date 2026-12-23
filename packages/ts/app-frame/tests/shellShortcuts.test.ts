/**
 * The shortcuts panel mounted into jsdom: a command bound only on the other
 * runtime shows that chord as a muted hint, e.g. "⌘W on desktop".
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { chordHint } from '@osdlc/ui/app/utils/chords'
import ShellShortcuts from '../app/components/ShellShortcuts.vue'
import type { WindowCommand } from '../app/composables/useShellWindow'

const closeTab = {
  id: 'shell.closeTab',
  title: 'Close Tab',
  keybindingMap: { desktop: 'mod+w' },
  when: 'tabSource.close || isDesktop',
  run: () => {},
} as unknown as WindowCommand

// Nuxt auto-imports reach the SFC as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = {
  chordHint,
  useShortcutsPanel: () => ({
    open: ref(true),
    snapshot: ref(new Map([['tabSource.close', true]])),
  }),
  useWindowCommands: () => computed(() => [closeTab]),
  useShortcuts: () => computed(() => []),
  usePlatform: () => ({ experiences: [], panels: [] }),
  useDsOs: () => ({ os: ref('mac') }),
}

const passthrough = (tag: string) =>
  defineComponent({
    setup:
      (_, { slots }) =>
      () =>
        h(tag, [slots.header?.(), slots.default?.()]),
  })

let app: App | null = null
let host: HTMLElement | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  for (const name of Object.keys(autoImports)) delete globals[name]
})

test('a web row bound only on the desktop shows the desktop chord as a hint', async () => {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(ShellShortcuts) })
  app.component('DsDialogBlur', passthrough('div'))
  app.component('DsInput', defineComponent({ setup: () => () => h('input') }))
  app.component('UKbd', passthrough('kbd'))
  app.mount(host)
  await nextTick()

  const row = [...host.querySelectorAll('.shell-shortcuts__row')].find((el) =>
    el.textContent?.includes('Close Tab'),
  )
  expect(row?.querySelector('[data-shell-shortcuts-other]')?.textContent?.trim()).toBe(
    '⌘W on desktop',
  )
  expect(row?.querySelectorAll('kbd')).toHaveLength(0)
})
