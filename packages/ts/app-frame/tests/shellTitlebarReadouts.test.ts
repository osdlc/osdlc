/**
 * The title bar's readouts: gated by the profile's regions, calling a
 * declaration only when its region is on, routing each click, and announcing
 * changes through one polite live region.
 *
 * Nuxt auto-imports (`useAppConfig`, `useRouter`) reach the SFC as free
 * identifiers on `globalThis`.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import ShellTitlebarReadouts from '../app/components/ShellTitlebarReadouts.vue'
import type { ShellProfile } from '../app/composables/useShellChrome'
import {
  registerActivityItem,
  registerStatusItem,
  type ShellActivityItem,
  type ShellStatusItem,
} from '../app/composables/useStatusItems'
import { SETTINGS_ROUTE } from '../app/utils/routes'

const globals = globalThis as Record<string, unknown>
let mounted: { app: App; host: HTMLElement } | null = null
const disposers: Array<() => void> = []

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  for (const off of disposers.splice(0)) off()
  delete globals.useAppConfig
  delete globals.useRouter
})

function mount(profile: ShellProfile | undefined) {
  const pushed: string[] = []
  globals.useAppConfig = () => ({ shell: { chrome: { profile } } })
  globals.useRouter = () => ({ push: async (to: string) => void pushed.push(to) })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(ShellTitlebarReadouts)
  app.component('UIcon', defineComponent({ setup: () => () => h('i') }))
  app.mount(host)
  mounted = { app, host }
  return { host, pushed }
}

const ONE = { preset: 'single-experience' } as const

function register(status: ShellStatusItem, activity: ShellActivityItem) {
  const useStatus = vi.fn(() => ref(status))
  const useActivity = vi.fn(() => ref(activity))
  disposers.push(
    registerStatusItem({ id: 'test.status', useStatus }),
    registerActivityItem({ id: 'test.activity', to: '/apps/jobs', useActivity }),
  )
  return { useStatus, useActivity }
}

const OK: ShellStatusItem = {
  level: 'ok',
  label: 'All backed up',
  detail: 'Every vault is fine.',
  to: '/apps/backup',
}
const RUNNING: ShellActivityItem = { running: 2, label: 'Activity: 2 running' }

describe('ShellTitlebarReadouts', () => {
  test('the workbench profile draws nothing and never calls a declaration', () => {
    const calls = register(OK, RUNNING)
    const { host } = mount(undefined)
    expect(host.querySelector('[data-shell-status-pill]')).toBeNull()
    expect(host.querySelector('[data-shell-activity]')).toBeNull()
    expect(host.querySelector('[data-shell-titlebar-settings]')).toBeNull()
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(calls.useStatus).not.toHaveBeenCalled()
    expect(calls.useActivity).not.toHaveBeenCalled()
  })

  test('single-experience draws all three and calls each declaration once', () => {
    const calls = register(OK, RUNNING)
    const { host } = mount(ONE)
    expect(host.querySelector('[data-shell-status-pill]')).not.toBeNull()
    expect(host.querySelector('[data-shell-activity]')).not.toBeNull()
    expect(host.querySelector('[data-shell-titlebar-settings]')).not.toBeNull()
    expect(calls.useStatus).toHaveBeenCalledTimes(1)
    expect(calls.useActivity).toHaveBeenCalledTimes(1)
  })

  test('a running indicator says "N running" in words, not a bare number', () => {
    register(OK, RUNNING)
    const { host } = mount(ONE)
    expect(host.querySelector('[data-shell-activity]')!.textContent?.trim()).toBe('2 running')
  })

  test('a region switched off by an override does not call its declaration', () => {
    const calls = register(OK, RUNNING)
    const { host } = mount({ ...ONE, regions: { activity: false, settings: false } })
    expect(host.querySelector('[data-shell-activity]')).toBeNull()
    expect(host.querySelector('[data-shell-titlebar-settings]')).toBeNull()
    expect(calls.useActivity).not.toHaveBeenCalled()
    expect(calls.useStatus).toHaveBeenCalledTimes(1)
  })

  test('a region with nothing registered renders nothing', () => {
    const { host } = mount(ONE)
    expect(host.querySelector('[data-shell-status-pill]')).toBeNull()
    expect(host.querySelector('[data-shell-activity]')).toBeNull()
    expect(host.querySelector('[data-shell-titlebar-settings]')).not.toBeNull()
  })

  test('each click routes: the pill to its target, the indicator to Activity, settings to Settings', () => {
    register(OK, RUNNING)
    const { host, pushed } = mount(ONE)
    host.querySelector<HTMLButtonElement>('[data-shell-status-pill]')!.click()
    host.querySelector<HTMLButtonElement>('[data-shell-activity]')!.click()
    host.querySelector<HTMLButtonElement>('[data-shell-titlebar-settings]')!.click()
    expect(pushed).toEqual(['/apps/backup', '/apps/jobs', SETTINGS_ROUTE])
  })

  test('the pill detail is real text tied in with aria-describedby', () => {
    register(OK, RUNNING)
    const { host } = mount(ONE)
    const pill = host.querySelector('[data-shell-status-pill]')!
    const id = pill.getAttribute('aria-describedby')!
    expect(host.querySelector(`[id="${id}"]`)?.textContent).toBe('Every vault is fine.')
  })

  test('one polite live region carries the pill and activity words, and follows changes', async () => {
    const status = ref<ShellStatusItem>(OK)
    disposers.push(
      registerStatusItem({ id: 'live.status', useStatus: () => status }),
      registerActivityItem({
        id: 'live.activity',
        to: '/apps/jobs',
        useActivity: () => ref(RUNNING),
      }),
    )
    const { host } = mount(ONE)
    const live = host.querySelectorAll('[role="status"]')
    expect(live).toHaveLength(1)
    expect(live[0]!.getAttribute('aria-live')).toBe('polite')
    expect(live[0]!.textContent).toBe('All backed up. Activity: 2 running')
    status.value = { level: 'error', label: 'Backup failing' }
    await nextTick()
    expect(live[0]!.textContent).toBe('Backup failing. Activity: 2 running')
  })
})

describe('the live region announces only meaningful changes', () => {
  async function liveWith(status: ShellStatusItem, activity: ShellActivityItem) {
    const s = ref(status)
    const a = ref(activity)
    disposers.push(
      registerStatusItem({ id: 'm.status', useStatus: () => s }),
      registerActivityItem({ id: 'm.activity', to: '/apps/jobs', useActivity: () => a }),
    )
    const { host } = mount(ONE)
    return { s, a, text: () => host.querySelector('[role="status"]')!.textContent?.trim() }
  }

  test('a running-count tick does not change it', async () => {
    const { a, text } = await liveWith(OK, { running: 2, label: 'Activity: 2 running' })
    a.value = { running: 3, label: 'Activity: 3 running' }
    await nextTick()
    expect(text()).toBe('All backed up. Activity: 2 running')
  })

  test('going from running to idle, and back, does', async () => {
    const { a, text } = await liveWith(OK, { running: 2, label: 'Activity: 2 running' })
    a.value = { running: 0, label: 'Activity: nothing running' }
    await nextTick()
    expect(text()).toBe('All backed up. Activity: nothing running')
    a.value = { running: 1, label: 'Activity: 1 running' }
    await nextTick()
    expect(text()).toBe('All backed up. Activity: 1 running')
  })

  test('a pill level change does, and a wording-only change does not', async () => {
    const { s, text } = await liveWith(OK, { running: 0, label: 'Activity: nothing running' })
    s.value = { ...OK, label: 'Everything saved' }
    await nextTick()
    expect(text()).toBe('All backed up. Activity: nothing running')
    s.value = { level: 'warn', label: 'Needs attention' }
    await nextTick()
    expect(text()).toBe('Needs attention. Activity: nothing running')
  })

  test('the problem flag turning on and off does', async () => {
    const { a, text } = await liveWith(OK, { running: 0, label: 'Activity: nothing running' })
    a.value = { running: 0, label: "Activity: can't tell what is running", problem: true }
    await nextTick()
    expect(text()).toBe("All backed up. Activity: can't tell what is running")
    a.value = { running: 0, label: 'Activity: nothing running' }
    await nextTick()
    expect(text()).toBe('All backed up. Activity: nothing running')
  })
})
