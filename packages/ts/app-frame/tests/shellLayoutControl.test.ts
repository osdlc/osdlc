/**
 * The ◫ layout control.
 *
 * Panel toggles: the controller is a real `@osdlc/panes-vue` group.
 *
 * One Escape, one effect: closing the layout flyout must not also leave scope
 * focus. Both listen on `window`. The band yields to a press something else
 * has already claimed with `preventDefault`, so the flyout has to claim
 * the press it uses, and claim it before the band sees it.
 *
 * Nuxt auto-imports reach the SFCs as free identifiers on `globalThis`.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  computed,
  createApp,
  defineComponent,
  h,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  type App,
} from 'vue'
import { createPaneGroup, type PaneGroupController } from '@osdlc/panes-vue'
import ScopeFocusBand from '../app/components/ScopeFocusBand.vue'
import ShellLayoutControl from '../app/components/ShellLayoutControl.vue'

const globals = globalThis as Record<string, unknown>
let controller: PaneGroupController
const autoImports = {
  ref,
  computed,
  onMounted,
  onUnmounted,
  useState: (_key: string, init: () => unknown) => ref(init()),
  useActivePaneController: () => computed(() => controller),
  useExperienceStrip: () => ref('top'),
  useAppearance: () => ({
    density: ref('comfy'),
    resolvedMode: ref('light'),
    setDensity: () => {},
    setMode: () => {},
  }),
  useRouter: () => ({ push: async () => {} }),
  isEditableTarget: () => false,
}

let mounted: { app: App; host: HTMLElement } | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
  controller = createPaneGroup([
    { id: 'scope', mode: 'resizable', width: 250, collapsible: true },
    { id: 'main', mode: 'flex', minWidth: 360 },
    { id: 'aux', mode: 'resizable', width: 300, collapsible: true },
  ])
})
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  for (const name of Object.keys(autoImports)) delete globals[name]
})

function mount(root: Parameters<typeof createApp>[0]): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(root)
  app.component('UIcon', defineComponent({ setup: () => () => h('i') }))
  app.mount(host)
  mounted = { app, host }
  return host
}

async function openMenu(): Promise<HTMLElement> {
  const host = mount(ShellLayoutControl)
  host.querySelector<HTMLButtonElement>('[data-shell-layout-trigger]')!.click()
  for (let i = 0; i < 50 && !host.querySelector('[data-shell-layout-menu]'); i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
  if (!host.querySelector('[data-shell-layout-menu]')) throw new Error('layout menu never opened')
  return host
}

function mountBoth() {
  const exits = ref(0)
  const Host = defineComponent({
    setup: () => () =>
      h('div', [
        h(ScopeFocusBand, {
          item: { id: 'v', label: 'V' },
          onExit: () => void (exits.value += 1),
        }),
        h(ShellLayoutControl),
      ]),
  })
  return { host: mount(Host), exits }
}

// A real keydown is cancelable; a synthetic one is not unless asked.
const escape = (target: Element) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )

describe('ShellLayoutControl panel toggles', () => {
  test('lists every collapsible pane on screen', async () => {
    const el = await openMenu()
    const ids = [...el.querySelectorAll('[data-shell-layout-pane]')].map((b) =>
      b.getAttribute('data-shell-layout-pane'),
    )
    expect(ids).toEqual(['scope', 'aux'])
  })

  test('leaves out a pane the page hides, which toggle() cannot change', async () => {
    controller.hide('scope')
    const el = await openMenu()
    const ids = [...el.querySelectorAll('[data-shell-layout-pane]')].map((b) =>
      b.getAttribute('data-shell-layout-pane'),
    )
    expect(ids).toEqual(['aux'])
  })
})

describe('Escape on the open layout flyout', () => {
  test('closes the flyout and leaves focus alone', async () => {
    const { host, exits } = mountBoth()
    const trigger = host.querySelector<HTMLElement>('[data-shell-layout-trigger]')!

    trigger.click()
    await nextTick()
    expect(host.querySelector('[data-shell-layout-menu]')).not.toBeNull()

    escape(trigger)
    await nextTick()

    expect(host.querySelector('[data-shell-layout-menu]')).toBeNull()
    expect(exits.value).toBe(0)
  })

  test('with the flyout closed, Escape still exits focus', async () => {
    const { host, exits } = mountBoth()

    escape(host.querySelector('[data-shell-layout-trigger]')!)
    await nextTick()

    expect(exits.value).toBe(1)
  })
})
