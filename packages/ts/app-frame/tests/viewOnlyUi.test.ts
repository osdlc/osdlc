/**
 * The view-only affordances: a "View only" badge in the titlebar, and the
 * settings surface rendering its sections disabled. Nuxt auto-imports reach
 * the SFCs as free identifiers on `globalThis`; the heavy children are stubbed.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { computed, createApp, defineComponent, h, ref, type App } from 'vue'
import SettingsSurface from '../app/components/SettingsSurface.vue'
import { resolveShellRegions } from '../app/composables/useShellChrome'
import ShellTitlebar from '../app/components/ShellTitlebar.vue'
import { provideAccess, resetAccess, useAccess } from '../app/composables/useAccess'
import { registerSettings, useSettings, useSettingsSections } from '../app/composables/useSettings'
import type { AccessState } from '../app/utils/access'

const globals = globalThis as Record<string, unknown>
const autoImports = {
  computed,
  useAccess,
  useSettingsSections,
  useHiddenSettings: () => computed(() => []),
  useContextPath: () => [],
  useShellRegions: () => computed(() => resolveShellRegions(undefined)),
  useAppConfig: () => ({ product: { name: 'Test' } }),
  useState: (_key: string, init: () => unknown) => ref(init()),
}

const READ: AccessState = { context: 'webRemote', grant: 'read', permissions: [] }
const FULL: AccessState = { context: 'webRemote', grant: 'full', permissions: ['write'] }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
}

let app: App | null = null
let host: HTMLElement | null = null

/** A provider that never answers: the viewer stays not-ready. */
const PENDING = new Promise<AccessState>(() => {})

async function mount(
  component: object,
  state: AccessState | typeof PENDING,
  props = {},
): Promise<HTMLElement> {
  provideAccess({ load: () => Promise.resolve(state) })
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(component, props)
  const Stub = defineComponent({ setup: () => () => h('div') })
  for (const name of [
    'ShellContextPath',
    'ShellSearchIndicator',
    'ShellLayoutControl',
    'ShellProductIdentity',
    'ShellTitlebarReadouts',
  ]) {
    app.component(name, Stub)
  }
  app.component('UIcon', Stub)
  app.component('DsEmptyState', Stub)
  app.mount(host)
  await settle()
  return host
}

beforeEach(() => Object.assign(globals, autoImports))
afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  resetAccess()
  useSettings().sections.splice(0)
  for (const name of Object.keys(autoImports)) delete globals[name]
})

describe('ShellTitlebar badge', () => {
  test('shows "View only" for a view-only viewer', async () => {
    const el = await mount(ShellTitlebar, READ)
    expect(el.querySelector('[data-shell-view-only]')?.textContent).toContain('View only')
  })

  test('does not flash before access is known', async () => {
    const el = await mount(ShellTitlebar, PENDING)
    expect(el.querySelector('[data-shell-view-only]')).toBeNull()
  })

  test('is absent for a viewer who can write', async () => {
    const el = await mount(ShellTitlebar, FULL)
    expect(el.querySelector('[data-shell-view-only]')).toBeNull()
  })
})

describe('SettingsSurface', () => {
  const Section = defineComponent({
    setup: () => () => h('button', { 'data-save': '' }, 'Save'),
  })

  test('renders the section disabled, with a notice, when read-only', async () => {
    registerSettings({ id: 'a', title: 'A', component: Section })
    const el = await mount(SettingsSurface, READ)
    const fieldset = el.querySelector('fieldset') as HTMLFieldSetElement
    expect(fieldset.disabled).toBe(true)
    expect(fieldset.querySelector('[data-save]')?.matches(':disabled')).toBe(true)
    expect(el.querySelector('[data-settings-view-only]')).not.toBeNull()
  })

  test('keeps the section disabled but shows no hint before access is known', async () => {
    registerSettings({ id: 'a', title: 'A', component: Section })
    const el = await mount(SettingsSurface, PENDING)
    expect((el.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect(el.querySelector('[data-settings-view-only]')).toBeNull()
  })

  test('leaves the section editable when the viewer can write', async () => {
    registerSettings({ id: 'a', title: 'A', component: Section })
    const el = await mount(SettingsSurface, FULL)
    expect((el.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(false)
    expect(el.querySelector('[data-save]')?.matches(':disabled')).toBe(false)
    expect(el.querySelector('[data-settings-view-only]')).toBeNull()
  })
})
