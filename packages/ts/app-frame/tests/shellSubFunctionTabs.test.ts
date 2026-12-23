/**
 * The sub-function tab's click, mounted into jsdom. A plain click switches the
 * function in place (`router.replace`); a modifier or middle click is left to
 * the browser, so the tab's real href can open in a new tab or window.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, type App } from 'vue'
import ShellSubFunctionTabs from '../app/components/ShellSubFunctionTabs.vue'
import { UIcon } from './stubs/components'

const select = vi.fn()
const subFunctionsOn = { value: true }
const module = { id: 'x', title: 'X' }
const subFunctions = [
  { id: 'a', title: 'A' },
  { id: 'b', title: 'B' },
]

vi.mock('../app/composables/useSubFunction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../app/composables/useSubFunction')>()),
  useActiveSubFunction: () =>
    computed(() => ({ module, subFunctions, active: subFunctions[0], onBaseRoute: true })),
  useSubFunctionNavigation: () => ({ select }),
}))
vi.mock('../app/composables/useExperienceStrip', () => ({
  useExperienceStripLevel: () => computed(() => 'experiences'),
}))
vi.mock('../app/composables/useShellChromeOverride', () => ({
  useShellChromeOverride: () => computed(() => ({ hideStrip: false })),
}))

// Nuxt auto-imports reach the SFC as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = {
  computed,
  useRoute: () => ({ path: '/apps/x', query: {} }),
  useShellRegions: () => computed(() => ({ subFunctions: subFunctionsOn.value })),
}

// NuxtLink stands in as a plain anchor: its href, and the fallthrough click.
const NuxtLink = defineComponent({
  props: { to: { type: String, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h('a', { href: props.to }, slots.default?.()),
})

let app: App | null = null
let host: HTMLElement | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
  select.mockReset()
  subFunctionsOn.value = true
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  for (const name of Object.keys(autoImports)) delete globals[name]
})

async function tab(id: string): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(ShellSubFunctionTabs)
  app.component('UIcon', UIcon)
  app.component('NuxtLink', NuxtLink)
  app.mount(host)
  await nextTick()
  const el = host.querySelector<HTMLElement>(`[data-shell-subfunction="${id}"]`)
  if (!el) throw new Error(`never arrived: the ${id} tab`)
  return el
}

/**
 * Whether the tab cancelled the click. Read at the document, after the tab's
 * own handler; the document listener then cancels the click so jsdom does not
 * attempt the navigation (it implements none and logs an error).
 */
function click(el: HTMLElement, init: MouseEventInit = {}): { defaultPrevented: boolean } {
  let prevented = false
  const record = (event: Event) => {
    prevented = event.defaultPrevented
    event.preventDefault()
  }
  document.addEventListener('click', record)
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }))
  document.removeEventListener('click', record)
  return { defaultPrevented: prevented }
}

describe('ShellSubFunctionTabs click', () => {
  test('a plain click switches the function in place', async () => {
    const el = await tab('b')
    const event = click(el)
    expect(event.defaultPrevented).toBe(true)
    expect(select).toHaveBeenCalledTimes(1)
    expect(select.mock.calls[0]?.[1]).toMatchObject({ id: 'b' })
  })

  test.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }])(
    'a %o click is left to the browser',
    async (modifier) => {
      const el = await tab('b')
      const event = click(el, modifier)
      expect(event.defaultPrevented).toBe(false)
      expect(select).not.toHaveBeenCalled()
    },
  )
})

describe('ShellSubFunctionTabs region gate', () => {
  test('the tab row renders with the subFunctions region on', async () => {
    await tab('a')
    expect(host?.querySelector('[data-shell-subfunctions]')).not.toBeNull()
  })

  test('the tab row is absent, not hidden, with the subFunctions region off', async () => {
    subFunctionsOn.value = false
    host = document.createElement('div')
    document.body.append(host)
    app = createApp(ShellSubFunctionTabs)
    app.component('UIcon', UIcon)
    app.component('NuxtLink', NuxtLink)
    app.mount(host)
    await nextTick()
    expect(host.querySelector('[data-shell-subfunctions]')).toBeNull()
  })
})
