/**
 * Field-level `requires`: a declarative settings field whose permission the
 * viewer lacks is not rendered. `useSettingsSection` and the child components
 * are stubbed; the form stand-in lists the field keys it is handed.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, createApp, defineComponent, h, ref, type App } from 'vue'
import { z } from 'zod'
import SettingsZodSection from '../app/components/SettingsZodSection.vue'
import { provideAccess, resetAccess, useAccess } from '../app/composables/useAccess'

const globals = globalThis as Record<string, unknown>
const autoImports = {
  computed,
  useSettingsSection: () => ({
    model: ref({}),
    status: ref('success'),
    error: ref(null),
    saving: ref(false),
    save: async () => true,
    load: async () => {},
  }),
}

const SCHEMA = z.object({ compactMode: z.boolean(), 'notify.os': z.boolean() })
const FIELD_REQUIRES = { 'notify.os': ['osNotifications'] } as const

const Passthrough = defineComponent({
  setup:
    (_p, { slots }) =>
    () =>
      h('div', slots.default?.()),
})
const Form = defineComponent({
  props: { fields: Array },
  setup: (p) => () =>
    h(
      'ul',
      (p.fields as { key: string }[]).map((f) => h('li', { 'data-field': f.key })),
    ),
})

let app: App | null = null
let host: HTMLElement | null = null

async function fieldsFor(permissions: ('osNotifications' | 'write')[]): Promise<string[]> {
  provideAccess({ load: async () => ({ context: 'webRemote', grant: 'full', permissions }) })
  const access = useAccess()
  host = document.createElement('div')
  app = createApp(SettingsZodSection, {
    namespace: 'shell',
    schema: SCHEMA,
    fieldRequires: FIELD_REQUIRES,
  })
  app.component('DsDataState', Passthrough)
  app.component('ShellConfigNoteForm', Form)
  app.mount(host)
  await vi.waitFor(() => expect(access.ready.value).toBe(true))
  await Promise.resolve()
  return [...host.querySelectorAll('[data-field]')].map((n) => n.getAttribute('data-field')!)
}

beforeEach(() => Object.assign(globals, autoImports))
afterEach(() => {
  app?.unmount()
  app = host = null
  resetAccess()
  for (const name of Object.keys(autoImports)) delete globals[name]
})

describe('settings field requires', () => {
  test('hides a field whose permission fails', async () => {
    expect(await fieldsFor(['write'])).toEqual(['compactMode'])
  })

  test('shows it when the viewer holds the permission', async () => {
    expect(await fieldsFor(['osNotifications'])).toEqual(['compactMode', 'notify.os'])
  })

  test('hides it before access loads (fails closed)', async () => {
    provideAccess({ load: () => new Promise(() => {}) })
    host = document.createElement('div')
    app = createApp(SettingsZodSection, {
      namespace: 'shell',
      schema: SCHEMA,
      fieldRequires: FIELD_REQUIRES,
    })
    app.component('DsDataState', Passthrough)
    app.component('ShellConfigNoteForm', Form)
    app.mount(host)
    await Promise.resolve()
    expect(useAccess().ready.value).toBe(false)
    expect(
      [...host.querySelectorAll('[data-field]')].map((n) => n.getAttribute('data-field')),
    ).toEqual(['compactMode'])
  })
})
