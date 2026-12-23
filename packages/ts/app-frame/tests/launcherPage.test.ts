/**
 * The launcher (`pages/index.vue`) lists the modules THIS window has and the
 * viewer may open, the same roster the strip, nav, palette and status-bar count
 * read. A card for any other module is a dead link: the window-scope guard sends
 * its route straight back to `/`.
 *
 * Nuxt auto-imports reach the SFC as free identifiers on `globalThis`; the
 * window's identity comes from the URL, as it does in the app.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, ref, type App, type Ref } from 'vue'
import { disposeModules, registerModule, usePlatform } from '../app/composables/useContributions'
import { provideAccess, resetAccess, useAccess } from '../app/composables/useAccess'
import LauncherPage from '../app/pages/index.vue'

const globals = globalThis as Record<string, unknown>
const autoImports = {
  useAppConfig: () => ({ product: { name: 'Lab', tagline: '' }, shell: {} }),
  // The page reads the registry only to pick the empty state's copy.
  usePlatform,
  navigateTo: () => {},
  useState: (key: string, init: () => unknown) => {
    let slot = slots.get(key)
    if (!slot) {
      slot = ref(init())
      slots.set(key, slot)
    }
    return slot
  },
}
let slots: Map<string, Ref<unknown>>
let mounted: { app: App; host: HTMLElement } | null = null

const passthrough = (tag: string) =>
  defineComponent({
    setup:
      (_, { slots: s }) =>
      () =>
        h(tag, s.default?.()),
  })

function mount(): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(LauncherPage)
  app.component('DsPage', passthrough('main'))
  app.component('DsPageHeader', passthrough('header'))
  app.component(
    'DsEmptyState',
    defineComponent({
      props: { title: { type: String, default: '' } },
      setup: (props) => () => h('aside', { 'data-empty': props.title }),
    }),
  )
  app.component('UIcon', passthrough('i'))
  app.component(
    'NuxtLink',
    defineComponent({
      props: { to: { type: String, default: '' } },
      setup:
        (props, { slots: s }) =>
        () =>
          h('a', { href: props.to }, s.default?.()),
    }),
  )
  app.component(
    'DsCard',
    defineComponent({
      props: { title: { type: String, default: '' } },
      setup: (props) => () => h('div', { 'data-card': props.title }),
    }),
  )
  app.mount(host)
  mounted = { app, host }
  return host
}

const emptyTitle = (host: HTMLElement) =>
  host.querySelector('[data-empty]')?.getAttribute('data-empty') ?? null

const cards = (host: HTMLElement) =>
  [...host.querySelectorAll('[data-card]')].map((el) => el.getAttribute('data-card'))

beforeEach(() => {
  slots = new Map()
  Object.assign(globals, autoImports)
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  disposeModules()
  resetAccess()
  window.history.replaceState(null, '', '/')
  for (const name of Object.keys(autoImports)) delete globals[name]
})

describe('the launcher grid', () => {
  test('a focused window leaves out a module that exists only in the workbench', () => {
    registerModule({ id: 'vaults', title: 'Vaults', windows: ['workbench'] })
    registerModule({ id: 'notes', title: 'Notes' })
    window.history.replaceState(null, '', '/?win=focused&item=v1')

    expect(cards(mount())).toEqual(['Notes'])
  })

  test('a module whose permissions the viewer lacks gets no card once access is known', async () => {
    provideAccess({
      load: async () => ({ context: 'webRemote', grant: 'read', permissions: [] }),
    })
    const access = useAccess()
    await vi.waitFor(() => expect(access.ready.value).toBe(true))
    registerModule({ id: 'terminal', title: 'Terminal', requiresPermissions: ['terminal'] })
    registerModule({ id: 'notes', title: 'Notes' })

    expect(cards(mount())).toEqual(['Notes'])
  })

  test('a window with no module of its own does not claim nothing is installed', () => {
    registerModule({ id: 'vaults', title: 'Vaults', windows: ['workbench'] })
    window.history.replaceState(null, '', '/?win=focused&item=v1')
    const host = mount()

    expect(cards(host)).toEqual([])
    expect(emptyTitle(host)).not.toBeNull()
    expect(emptyTitle(host)).not.toMatch(/nothing is installed/)
  })

  test('a shell with no module at all says nothing is installed', () => {
    expect(emptyTitle(mount())).toMatch(/nothing is installed/)
  })
})
