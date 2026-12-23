/**
 * `/lab`'s live appearance selects show the state `useAppearance()` actually
 * holds. Each `<select>` is bound one-way (`:value="axis.current()"`), so two
 * things can leave it showing something else:
 *
 *   1. a refused change. `setIcons()` refuses an unavailable rendering and
 *      leaves state alone; no reactive source moves, Vue never re-patches the
 *      element, and the DOM keeps the option the user picked;
 *   2. a current value with no option. The panels axis takes any registered
 *      indicator style, and a select whose value matches no option shows blank.
 *
 * The page mounts for real under jsdom, against the real `useAppearance()`.
 * Nuxt auto-imports reach the SFC as free identifiers on `globalThis`, and so
 * do the ui composables' `#imports` (vitest.config.ts aliases it to ui's
 * stand-in, which reads them from `globalThis`). The `D*` components are
 * unresolved and render as plain elements, which is all these assertions need.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  computed,
  createApp,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type App,
  type Ref,
} from 'vue'
import {
  BUILT_IN_PANE_INDICATORS,
  RAIL_INDICATOR,
  createPaneIndicatorRegistry,
  type PaneGroupController,
} from '@osdlc/panes-vue'
import { useAppearance } from '@osdlc/ui/app/composables/useAppearance'
import { useActivePaneController } from '../app/composables/usePaneCommands'
import LabPage from './fixtures/LabPage.vue'

const globals = globalThis as Record<string, unknown>
let slots: Map<string, Ref<unknown>>

const autoImports: Record<string, unknown> = {
  computed,
  ref,
  reactive,
  shallowRef,
  watch,
  nextTick,
  onMounted,
  onUnmounted,
  useState: (key: string, init: () => unknown) => {
    let slot = slots.get(key)
    if (!slot) {
      slot = ref(init())
      slots.set(key, slot)
    }
    return slot
  },
  // The real useDsTheme, reached through useAppearance, reads the colour mode.
  useColorMode: () => ({ preference: 'system', value: 'light' }),
  useDsTheme: () => ({
    isDark: ref(false),
    resolvedTheme: ref('light'),
    toggleTheme: () => {},
    preference: ref('light'),
  }),
  useAppearance,
  useContextPath: () => computed(() => []),
  registerPathSegments: () => () => {},
}

// jsdom has no ResizeObserver; the page's live <PaneGroup> creates one on mount.
if (!('ResizeObserver' in globalThis)) {
  globals.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

let mounted: { app: App; host: HTMLElement } | null = null

function mount(): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(LabPage)
  app.mount(host)
  mounted = { app, host }
  return host
}

/** Flush Vue's scheduler and the microtasks queued behind it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await nextTick()
    await new Promise<void>((done) => setTimeout(done, 0))
  }
}

function axisSelect(host: HTMLElement, axis: string): HTMLSelectElement {
  const select = host.querySelector<HTMLSelectElement>(`select[data-lab-appearance="${axis}"]`)
  if (!select) throw new Error(`no select for the ${axis} axis`)
  return select
}

beforeEach(() => {
  slots = new Map()
  Object.assign(globals, autoImports)
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  useActivePaneController().value = null
  for (const name of Object.keys(autoImports)) delete globals[name]
})

describe('the lab icon-rendering select', () => {
  test('snaps back to the current rendering when setIcons() refuses the pick', async () => {
    const host = mount()
    // Let the mount's own follow-up render (`onMounted(readTokens)`) land first.
    // A user picks long after it; a re-render still pending when the change
    // fires would re-patch the select and hide the defect.
    await settle()
    const select = axisSelect(host, 'icons')
    expect(select.value).toBe('outline')

    select.value = 'solid'
    select.dispatchEvent(new Event('change'))
    // A drain, not a wait: the assertion is that no later render moves it.
    await settle()

    expect(useAppearance().icons.value).toBe('outline')
    expect(select.value).toBe('outline')
  })
})

describe('the lab collapsed-panels select', () => {
  test('offers every selectable built-in indicator style, plus auto', () => {
    const select = axisSelect(mount(), 'panels')
    const offered = [...select.options].map((option) => option.value)

    expect(offered).toEqual([
      'auto',
      ...BUILT_IN_PANE_INDICATORS.filter((style) => !style.hidden).map((style) => style.id),
    ])
  })

  test('shows rail when the user setting is rail', async () => {
    useAppearance().setPanels('rail')
    const select = axisSelect(mount(), 'panels')
    await nextTick()

    expect(select.value).toBe('rail')
  })

  test("shows a style the host registered on the shell's live pane controller", async () => {
    // The Settings row lists the active controller's registry, so a host style
    // can be the user setting; the lab must show it rather than a blank select.
    const indicators = createPaneIndicatorRegistry()
    indicators.register({ ...RAIL_INDICATOR, id: 'ledge', label: 'Ledge' })
    useActivePaneController().value = { indicators } as unknown as PaneGroupController
    useAppearance().setPanels('ledge')
    const select = axisSelect(mount(), 'panels')
    await nextTick()

    expect(select.value).toBe('ledge')
  })

  test('lists a style registered after the page mounted', async () => {
    // The registry is reactive, so the options follow it without a remount.
    const indicators = createPaneIndicatorRegistry()
    useActivePaneController().value = { indicators } as unknown as PaneGroupController
    const select = axisSelect(mount(), 'panels')
    await settle()
    expect([...select.options].map((option) => option.value)).not.toContain('ledge')

    indicators.register({ ...RAIL_INDICATOR, id: 'ledge', label: 'Ledge' })
    useAppearance().setPanels('ledge')

    await vi.waitFor(() => expect(select.value).toBe('ledge'))
  })
})
