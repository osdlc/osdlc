/**
 * A tab's "Open in…" list belongs to the latest open of its menu.
 *
 * The list is re-probed on every expand. Closing and reopening the same tab's
 * menu while the first probe is still out must not let that older probe write
 * the list or clear the spinner.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App, type PropType } from 'vue'
import ShellDocumentTabs from '../app/components/ShellDocumentTabs.vue'
import { provideAccess, resetAccess } from '../app/composables/useAccess'
import { closeAllDocuments, openDocument } from '../app/composables/useDocumentTabs'
import { registerOpenIn, type OpenInApp } from '../app/composables/useOpenIn'

// Nuxt auto-imports reach the SFC's composables as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = {
  useState: (_key: string, init: () => unknown) => ref(init()),
  useRoute: () => ({ path: '/', query: {} }),
}

beforeEach(() => {
  Object.assign(globals, autoImports)
  // The "Open in…" button needs the viewer to hold `launchApps`.
  provideAccess({
    load: async () => ({ context: 'webLocal', grant: 'full', permissions: ['launchApps'] }),
  })
})

/** Renders its trigger and its content, and exposes its `update:open` handler. */
let setOpen: ((open: boolean) => void) | null = null
const UPopover = defineComponent({
  props: { open: Boolean },
  emits: ['update:open'],
  setup(_props, { slots, emit }) {
    setOpen = (open) => emit('update:open', open)
    return () => h('div', [slots.default?.(), slots.content?.()])
  },
})

/** Writes what it was handed onto the DOM, where the test can read it. */
const ShellOpenInMenu = defineComponent({
  props: {
    apps: { type: Array as PropType<OpenInApp[]>, default: () => [] },
    loading: Boolean,
  },
  setup: (props) => () =>
    h('div', {
      'data-menu': '',
      'data-apps': props.apps.map((app) => app.id).join(','),
      'data-loading': String(props.loading),
    }),
})

const UIcon = defineComponent({ setup: () => () => h('i') })

let mounted: { app: App; host: HTMLElement; unregister: () => void } | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted?.unregister()
  mounted = null
  setOpen = null
  closeAllDocuments()
  resetAccess()
  for (const name of Object.keys(autoImports)) delete globals[name]
})

/** A provider whose every `list` call waits until the test settles it. */
function pendingProvider() {
  const calls: Array<(apps: OpenInApp[]) => void> = []
  const unregister = registerOpenIn({
    list: () => new Promise<OpenInApp[]>((resolve) => calls.push(resolve)),
    open: async () => null,
  })
  return { calls, unregister }
}

const app = (id: string): OpenInApp => ({ id, name: id, isDefault: false })

/** Poll until `check` holds, or fail naming what never arrived. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 1))
  }
  throw new Error(`never arrived: ${what}`)
}

/** A fixed drain, for asserting that nothing more arrives. */
async function drain(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountTabs(unregister: () => void) {
  openDocument({ scopeItem: 'v1', path: 'a.md' })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const vue = createApp(ShellDocumentTabs)
  vue.component('UPopover', UPopover)
  vue.component('ShellOpenInMenu', ShellOpenInMenu)
  vue.component('UIcon', UIcon)
  vue.mount(host)
  mounted = { app: vue, host, unregister }
  const menu = () => host.querySelector('[data-menu]')!
  return {
    apps: () => menu().getAttribute('data-apps'),
    loading: () => menu().getAttribute('data-loading'),
  }
}

describe("a reopened tab menu shows the latest probe's list", () => {
  test('an older probe that settles last does not replace the newer list', async () => {
    const provider = pendingProvider()
    const tabs = mountTabs(provider.unregister)
    await until(() => setOpen !== null, 'the open-in popover')

    setOpen!(true)
    setOpen!(false)
    setOpen!(true)
    await until(() => provider.calls.length === 2, 'two list probes')

    provider.calls[1]!([app('new')])
    await until(() => tabs.apps() === 'new', "the second probe's list")

    provider.calls[0]!([app('old')])
    await drain()

    expect(tabs.apps()).toBe('new')
  })

  test("an older probe that settles first does not end the newer probe's loading", async () => {
    const provider = pendingProvider()
    const tabs = mountTabs(provider.unregister)
    await until(() => setOpen !== null, 'the open-in popover')

    setOpen!(true)
    setOpen!(false)
    setOpen!(true)
    await until(() => provider.calls.length === 2, 'two list probes')

    provider.calls[0]!([app('old')])
    await drain()

    expect(tabs.apps()).toBe('')
    expect(tabs.loading()).toBe('true')

    provider.calls[1]!([app('new')])
    await until(() => tabs.apps() === 'new', "the second probe's list")
    expect(tabs.loading()).toBe('false')
  })
})
