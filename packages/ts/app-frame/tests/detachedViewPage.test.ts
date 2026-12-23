/**
 * The detached-view page (`pages/view/[contribution].vue`) against the real
 * `useDetachedView` and the window's real `sessionStorage`. What it pins is the
 * page's own wiring: the boot URL's `view.t0` reaches the hand-back record's
 * key, so a reload of the same URL is released while a new detach into the same
 * window id is not, and a released window closes itself.
 *
 * Nuxt auto-imports reach the SFC as free identifiers on `globalThis`; the route
 * is read off `window.location`, as the app's router would give it.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue'
import { VIEW_QUERY, viewItem } from '../app/utils/detachedView'
import { disposeModules, registerModule } from '../app/composables/useContributions'
import { resetDetachedView } from '../app/composables/useDetachedViews'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { VIEW_KEY_DETACHED } from '../app/composables/useViewCommands'
import DetachedViewPage from '../app/pages/view/[contribution].vue'

const globals = globalThis as Record<string, unknown>
let slots: Map<string, Ref<unknown>>
const autoImports = {
  useState: (key: string, init: () => unknown) => {
    let slot = slots.get(key)
    if (!slot) {
      slot = ref(init())
      slots.set(key, slot)
    }
    return slot
  },
  useRoute: () => {
    const url = new URL(window.location.href)
    return {
      params: { contribution: url.pathname.split('/').at(-1) ?? '' },
      query: Object.fromEntries(url.searchParams),
    }
  },
  useContextKeys,
}

let mounted: { app: App; host: HTMLElement } | null = null
let restored: string[]

/** Boot the page as a fresh load of the detach URL stamped `t0`. */
async function boot(t0: string): Promise<HTMLElement> {
  slots = new Map()
  resetDetachedView()
  const query = new URLSearchParams({
    win: 'surface',
    item: viewItem('demo.terminal', 'main'),
    [VIEW_QUERY.state]: JSON.stringify({ text: 'boot state' }),
    [VIEW_QUERY.t0]: t0,
  })
  window.history.replaceState(null, '', `/view/demo.terminal?${query}`)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(DetachedViewPage)
  app.component(
    'DetachedViewFrame',
    defineComponent({ setup: () => () => h('div', { 'data-frame': '' }) }),
  )
  app.mount(host)
  mounted = { app, host }
  await nextTick()
  return host
}

/** The window goes away: `pagehide`, then the page is gone. */
function leave(): void {
  window.dispatchEvent(new Event('pagehide'))
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
}

beforeEach(() => {
  restored = []
  Object.assign(globals, autoImports)
  window.sessionStorage.clear()
  vi.spyOn(window, 'close').mockImplementation(() => {})
  registerModule({
    id: 'demo',
    title: 'Demo',
    contributes: {
      panels: [
        {
          id: 'demo.terminal',
          title: 'Terminal',
          location: 'bottom',
          component: {},
          detachable: true,
          serialize: () => ({ text: 'popup state' }),
          restore: (params) => void restored.push(params.text ?? ''),
        },
      ],
    },
  })
})

afterEach(() => {
  leave()
  disposeModules()
  resetContextKeys()
  resetDetachedView()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
  for (const name of Object.keys(autoImports)) delete globals[name]
})

describe('the detached-view page', () => {
  test('a reload of the same detach URL shows no panel and closes the window', async () => {
    expect((await boot('1000')).querySelector('[data-frame]')).not.toBeNull()
    expect(restored).toEqual(['boot state'])
    leave()

    const reloaded = await boot('1000')
    expect(reloaded.querySelector('[data-frame]')).toBeNull()
    expect(restored).toEqual(['boot state'])
    await vi.waitFor(() => expect(window.close).toHaveBeenCalledTimes(1))
  })

  test('a released window does not turn on the detached-only commands', async () => {
    await boot('1000')
    expect(useContextKeys().get(VIEW_KEY_DETACHED)).toBe(true)
    leave()

    // `window.close()` may be refused (a URL opened by hand), leaving the page
    // up: its "Move Back to Main Window" must not be on offer.
    await boot('1000')
    expect(useContextKeys().get(VIEW_KEY_DETACHED)).toBeUndefined()
  })

  test('a new detach into the same window id mounts the panel again', async () => {
    await boot('1000')
    leave()

    const next = await boot('2000')
    expect(next.querySelector('[data-frame]')).not.toBeNull()
    expect(restored).toEqual(['boot state', 'boot state'])
    expect(window.close).not.toHaveBeenCalled()
  })
})
