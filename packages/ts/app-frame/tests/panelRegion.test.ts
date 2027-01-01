/**
 * The panel regions at all three locations (bottom, left, right):
 * `contributes.panels` registration and unload, the bottom region's wiring to
 * a real pane group (show, hide, toggle, maximize, persisted size), the context
 * keys and commands, and the tab component. The group is a real
 * `createPaneGroup` controller, so a collapse or resize asserted here is the
 * one the layout's group would make.
 */
import {
  createApp,
  defineComponent,
  effectScope,
  h,
  nextTick,
  ref,
  shallowRef,
  type App,
} from 'vue'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createPaneGroup, type PaneGroupController } from '@osdlc/panes-vue'

import ShellPanelRegion from '../app/components/ShellPanelRegion.vue'
import {
  disposeModules,
  registerModule,
  useContributions,
  useModuleStates,
  usePanels,
  type ModuleManifest,
  type PanelContribution,
} from '../app/composables/useContributions'
import { registerContextMenu } from '../app/composables/useContextMenu'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerSettings } from '../app/composables/useSettings'
import { useViewHost } from '../app/composables/useDetachedViews'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import {
  PANEL_COMMAND_IDS,
  PANEL_KEY_AVAILABLE,
  PANEL_KEY_MAXIMIZED,
  PANEL_KEY_VISIBLE,
  PANEL_MAIN,
  PANEL_PANE,
  PANEL_REGION_PANES,
  PANEL_REGION_STORE_KEY,
  useActivePanelRegion,
  resetPanelSelection,
  usePanelCommands,
  usePanelRegion,
} from '../app/composables/usePanelRegion'
import { provideAccess, resetAccess, useAccess } from '../app/composables/useAccess'
import {
  panelLocationStoreKey,
  movePanel,
  panelLocationOf,
  resetPanelLocations,
} from '../app/composables/usePanelLocations'
import { mergeShellChromeOverrides } from '../app/composables/useShellChromeOverride'
import type { PanePersistenceStore, PaneSnapshot } from '../app/composables/usePanePersistence'
import { parseWhen } from '../app/utils/when'
import { resetTabSources, runTabVerb } from '../app/composables/useTabSources'

beforeAll(() => {
  // `registerModule` fans out through Nuxt auto-imports, i.e. free identifiers on `globalThis`.
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink })
})

afterEach(() => {
  resetAccess()
  resetPanelLocations()
  resetPanelSelection()
  disposeModules()
  resetContextKeys()
  resetTabSources()
  vi.useRealTimers()
})

const Stub = defineComponent({ setup: () => () => h('div') })
const panel = (id: string, extra: Partial<PanelContribution> = {}): PanelContribution => ({
  id,
  title: id,
  location: 'bottom',
  component: Stub,
  ...extra,
})
const mod = (id: string, panels: PanelContribution[]): ModuleManifest => ({
  id,
  title: id,
  contributes: { panels },
})
const ids = () => usePanels('bottom').value.map((p) => p.id)

/** A viewer without `write`; a module that requires it contributes panels they may not see. */
async function viewOnly(): Promise<void> {
  provideAccess({
    load: async () => ({ context: 'webRemote', grant: 'read', permissions: [] }),
  })
  const access = useAccess()
  await vi.waitFor(() => expect(access.ready.value).toBe(true))
}
const gated = (panels: PanelContribution[]): ModuleManifest => ({
  ...mod('gated', panels),
  requiresPermissions: ['write'],
})

describe('non-permitted panels', () => {
  test.each(['bottom', 'left', 'right'] as const)(
    'a non-permitted panel stays hidden at %s',
    async (location) => {
      registerModule(gated([panel('g.one', { location })]))
      await viewOnly()
      expect(usePanels(location).value).toEqual([])
    },
  )

  test('moving or locating a non-permitted panel behaves like an unknown id', async () => {
    registerModule(gated([panel('g.one')]))
    await viewOnly()
    expect(panelLocationOf('g.one')).toBeUndefined()
    expect(movePanel('g.one', 'left')).toBe(false)
    expect(panelLocationOf('g.one')).toBeUndefined()
    expect(window.localStorage.getItem(panelLocationStoreKey())).toBeNull()
  })
})

describe('contributes.panels', () => {
  test('a module that contributes a bottom panel shows it, stamped with its owner', () => {
    registerModule(mod('term', [panel('term.shell', { title: 'Terminal' })]))
    expect(usePanels('bottom').value).toMatchObject([
      { id: 'term.shell', title: 'Terminal', from: 'term' },
    ])
  })

  test('panels are ordered by `order`, then by registration', () => {
    registerModule(mod('a', [panel('a.late', { order: 5 }), panel('a.first')]))
    registerModule(mod('b', [panel('b.first')]))
    expect(ids()).toEqual(['a.first', 'b.first', 'a.late'])
  })

  test('unregistering the module removes its panels and nobody else`s', () => {
    const a = registerModule(mod('a', [panel('a.one'), panel('a.two')]))
    registerModule(mod('b', [panel('b.one')]))
    a.unregister()
    expect(ids()).toEqual(['b.one'])
    expect(useContributions().panels.map((p) => p.id)).toEqual(['b.one'])
  })

  test('ctx.registerPanel from setup is withdrawn with the module, or early', () => {
    let drop: () => void = () => {}
    const handle = registerModule({
      id: 'dyn',
      title: 'dyn',
      setup(ctx) {
        ctx.registerPanel(panel('dyn.a'))
        drop = ctx.registerPanel(panel('dyn.b'))
      },
    })
    expect(ids()).toEqual(['dyn.a', 'dyn.b'])
    drop()
    expect(ids()).toEqual(['dyn.a'])
    handle.unregister()
    expect(ids()).toEqual([])
  })

  test('a failing manifest withdraws what it had already registered', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    registerModule(mod('a', [panel('shared')]))
    registerModule({
      id: 'b',
      title: 'b',
      contributes: {
        commands: [{ id: 'b.cmd', title: 'b', run: () => {} }],
        panels: [panel('b.ok'), panel('shared')],
      },
    })
    expect(useModuleStates().value.find((m) => m.id === 'b')?.state).toBe('FAILED')
    expect(ids()).toEqual(['shared'])
    expect(useContributions().commands.some((c) => c.id === 'b.cmd')).toBe(false)
  })

  test('a panel id already registered fails the second module and leaves the first intact', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    registerModule(mod('a', [panel('shared')]))
    registerModule(mod('b', [panel('shared')]))
    expect(useModuleStates().value.find((m) => m.id === 'b')?.state).toBe('FAILED')
    expect(usePanels('bottom').value.map((p) => p.from)).toEqual(['a'])
  })
})

/** A store held in memory, with the writes it received. */
function memoryStore(initial: PaneSnapshot | null = null) {
  let saved = initial
  const writes: PaneSnapshot[] = []
  const store: PanePersistenceStore = {
    get: () => saved,
    set: (_key, snapshot) => {
      saved = snapshot
      writes.push(snapshot)
    },
  }
  return { store, writes, saved: () => saved }
}

/** The region over a real column group of the layout's panes, container 600 tall. */
function harness(
  options: { hidden?: boolean; store?: PanePersistenceStore; seed?: PaneSnapshot | null } = {},
) {
  const memory = memoryStore(options.seed ?? null)
  const store = options.store ?? memory.store
  const hidden = ref(options.hidden ?? false)
  const controllerRef = shallowRef<PaneGroupController | null>(null)
  const scope = effectScope()
  const region = scope.run(() => {
    const r = usePanelRegion(controllerRef, { hidden, store, debounceMs: 10 })
    controllerRef.value = createPaneGroup(r.hydrate(), { axis: 'column' })
    controllerRef.value.containerWidth.value = 600
    controllerRef.value.enforceConstraints()
    return r
  })!
  return {
    region,
    controller: controllerRef as { value: PaneGroupController },
    hidden,
    scope,
    ...memory,
  }
}

const panelState = (c: { value: PaneGroupController }) => c.value.state[PANEL_PANE]!

describe('the region over a column pane group', () => {
  beforeEach(() => {
    registerModule(mod('term', [panel('term.shell'), panel('term.log', { order: 1 })]))
  })

  test('shows the panel pane while a panel is contributed, and withholds it when none is', async () => {
    const { controller, region } = harness()
    await nextTick()
    expect(region.available.value).toBe(true)
    expect(panelState(controller).hidden).toBe(false)

    disposeModules()
    await nextTick()
    expect(region.available.value).toBe(false)
    expect(panelState(controller).hidden).toBe(true)

    registerModule(mod('later', [panel('later.p')]))
    await nextTick()
    expect(panelState(controller).hidden).toBe(false)
  })

  test('the active tab is the selected one, falling back to the first when it is gone', async () => {
    const { region } = harness()
    expect(region.activeId.value).toBe('term.shell')
    region.select('term.log')
    expect(region.activeId.value).toBe('term.log')
    disposeModules()
    registerModule(mod('other', [panel('other.p')]))
    expect(region.activeId.value).toBe('other.p')
  })

  test('with focus in the region, next tab selects the next panel and focuses its tab', () => {
    const { region } = harness()
    const el = document.createElement('section')
    el.dataset['panelRegion'] = 'bottom'
    el.innerHTML =
      '<button id="panel-tab-term.shell"></button><button id="panel-tab-term.log"></button>'
    document.body.append(el)
    el.querySelector<HTMLElement>('button')!.focus()
    expect(useContextKeys().get('tabSource')).toBe('panels.bottom')
    runTabVerb('next')
    expect(region.activeId.value).toBe('term.log')
    expect(document.activeElement?.id).toBe('panel-tab-term.log')
    el.remove()
  })

  test('toggle collapses and expands the panel pane', async () => {
    const { region, controller } = harness()
    expect(region.visible.value).toBe(true)
    region.toggle()
    expect(panelState(controller).collapsed).toBe(true)
    expect(region.visible.value).toBe(false)
    region.toggle()
    expect(panelState(controller).collapsed).toBe(false)
    expect(region.visible.value).toBe(true)
  })

  test("a panel moved back opens the collapsed region on its tab; another region's does not", () => {
    let movedBack!: (id: string) => void
    vi.spyOn(useViewHost(), 'onMovedBack').mockImplementation((listener) => {
      movedBack = listener
      return () => {}
    })
    const { region, controller } = harness()
    region.toggle()
    movedBack('elsewhere')
    expect(panelState(controller).collapsed).toBe(true)
    expect(region.activeId.value).toBe('term.shell')
    movedBack('term.log')
    expect(panelState(controller).collapsed).toBe(false)
    expect(region.activeId.value).toBe('term.log')
  })

  test('a hidePanels claim hides the pane, keeps its height, and toggle is inert', async () => {
    const { region, controller, hidden } = harness()
    controller.value.resize(PANEL_PANE, 300)
    hidden.value = true
    await nextTick()
    expect(region.available.value).toBe(false)
    expect(panelState(controller).hidden).toBe(true)
    region.toggle()
    expect(panelState(controller).collapsed).toBe(false)

    hidden.value = false
    await nextTick()
    expect(panelState(controller).hidden).toBe(false)
    expect(panelState(controller).width).toBe(300)
  })

  test('maximize fills the main area and the second toggle restores the height', async () => {
    const { region, controller } = harness()
    controller.value.resize(PANEL_PANE, 260)

    region.toggleMaximize()
    expect(region.maximized.value).toBe(true)
    expect(controller.value.state[PANEL_MAIN]!.hidden).toBe(true)
    expect(panelState(controller).width).toBe(600)

    region.toggleMaximize()
    expect(region.maximized.value).toBe(false)
    expect(controller.value.state[PANEL_MAIN]!.hidden).toBe(false)
    expect(panelState(controller).width).toBe(260)
  })

  test('in a narrow window the region is a drawer, and maximize takes it out of it', async () => {
    const { region, controller, writes } = harness({
      seed: { [PANEL_PANE]: { width: 300, collapsed: true } },
    })
    const c = controller.value
    c.drawers.value = true
    expect(region.visible.value).toBe(false)
    region.reveal()
    expect(region.visible.value).toBe(true)
    expect(panelState(controller).collapsed, 'the saved choice stays').toBe(true)

    region.toggleMaximize()
    await nextTick()
    expect(region.maximized.value).toBe(true)
    expect(c.isFolded(PANEL_PANE)).toBe(false)
    expect(c.peeking.value).toBeNull()
    expect(panelState(controller).width).toBe(600)

    region.toggle()
    await nextTick()
    expect(region.maximized.value).toBe(false)
    expect(region.visible.value, 'toggle puts it away').toBe(false)
    expect(panelState(controller).collapsed).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(writes).toEqual([])
  })

  test('maximize follows the container, and is inert while the region is collapsed', async () => {
    const { region, controller } = harness()
    region.toggle()
    region.toggleMaximize()
    expect(region.maximized.value).toBe(false)

    region.toggle()
    region.toggleMaximize()
    controller.value.containerWidth.value = 700
    await nextTick()
    expect(panelState(controller).width).toBe(700)
  })

  test('toggle restores from maximize before it collapses', async () => {
    const { region, controller } = harness()
    region.toggleMaximize()
    region.toggle()
    expect(region.maximized.value).toBe(false)
    expect(controller.value.state[PANEL_MAIN]!.hidden).toBe(false)
    expect(panelState(controller).collapsed).toBe(true)
  })

  test('the tab-row collapse button collapsing a maximized region restores the main area', async () => {
    const { region, controller } = harness()
    region.toggleMaximize()
    controller.value.collapse(PANEL_PANE)
    await nextTick()
    expect(region.maximized.value).toBe(false)
    expect(controller.value.state[PANEL_MAIN]!.hidden).toBe(false)
  })

  test('losing the last panel while maximized restores the main area', async () => {
    const { region, controller } = harness()
    region.toggleMaximize()
    disposeModules()
    await nextTick()
    expect(region.maximized.value).toBe(false)
    expect(controller.value.state[PANEL_MAIN]!.hidden).toBe(false)
  })

  test('sets the three context keys and clears them with the scope', async () => {
    const keys = useContextKeys()
    const { region, scope } = harness()
    await nextTick()
    expect(keys.get(PANEL_KEY_AVAILABLE)).toBe(true)
    expect(keys.get(PANEL_KEY_VISIBLE)).toBe(true)
    expect(keys.get(PANEL_KEY_MAXIMIZED)).toBe(false)

    region.toggle()
    await nextTick()
    expect(keys.get(PANEL_KEY_VISIBLE)).toBe(false)

    scope.stop()
    expect(keys.get(PANEL_KEY_AVAILABLE)).toBeUndefined()
    expect(useActivePanelRegion().value).toBeNull()
  })
})

describe('persistence', () => {
  beforeEach(() => {
    registerModule(mod('term', [panel('term.shell')]))
  })

  test('the height and collapse are written under the region key, debounced', async () => {
    vi.useFakeTimers()
    const { controller, writes } = harness()
    await nextTick() // the baseline resolves first; only later changes are user edits
    controller.value.resize(PANEL_PANE, 310)
    await nextTick()
    expect(writes).toEqual([])
    vi.advanceTimersByTime(10)
    expect(writes).toEqual([{ [PANEL_PANE]: { width: 310, collapsed: false } }])
  })

  test('a saved height and collapse seed the group on boot', () => {
    const { controller } = harness({ seed: { [PANEL_PANE]: { width: 333, collapsed: true } } })
    expect(panelState(controller).width).toBe(333)
    expect(panelState(controller).collapsed).toBe(true)
  })

  test('the store key is the one region, not an experience', () => {
    expect(PANEL_REGION_STORE_KEY).toBe('panel-region')
    expect(PANEL_REGION_PANES.map((p) => p.id)).toEqual([PANEL_MAIN, PANEL_PANE])
    // The stage survives maximize; the tab row is the panel's only header.
    expect(PANEL_REGION_PANES.find((p) => p.id === PANEL_MAIN)?.keepMounted).toBe(true)
    expect(PANEL_REGION_PANES.find((p) => p.id === PANEL_PANE)?.header).toBe(false)
    // The outer layout's `[data-pane='main']` rules must not match the inner content pane.
    expect(PANEL_MAIN).not.toBe('main')
  })

  test('a maximized height is never written, so a reload keeps the chosen height', async () => {
    vi.useFakeTimers()
    const { region, controller, writes, saved } = harness()
    await nextTick()
    controller.value.resize(PANEL_PANE, 250)
    await nextTick()
    vi.advanceTimersByTime(10)
    expect(saved()).toEqual({ [PANEL_PANE]: { width: 250, collapsed: false } })
    const written = writes.length

    region.toggleMaximize()
    await nextTick()
    vi.advanceTimersByTime(50)
    expect(writes.length).toBe(written)

    region.toggleMaximize()
    await nextTick()
    vi.advanceTimersByTime(50)
    expect(saved()).toEqual({ [PANEL_PANE]: { width: 250, collapsed: false } })
  })

  test.each([
    ['toggle', (r: { toggle(): void }) => r.toggle()],
    [
      'the indicator collapse',
      (_r: unknown, c: { value: PaneGroupController }) => c.value.collapse(PANEL_PANE),
    ],
  ] as const)('collapsing out of maximize through %s is written', async (_name, collapse) => {
    vi.useFakeTimers()
    const { region, controller, saved, scope } = harness()
    await nextTick()
    controller.value.resize(PANEL_PANE, 250)
    await nextTick()
    vi.advanceTimersByTime(10)
    expect(saved()).toEqual({ [PANEL_PANE]: { width: 250, collapsed: false } })

    region.toggleMaximize()
    await nextTick()
    collapse(region, controller)
    await nextTick()
    await nextTick()
    vi.advanceTimersByTime(50)
    scope.stop()
    expect(panelState(controller).collapsed).toBe(true)
    expect(saved()).toEqual({ [PANEL_PANE]: { width: 250, collapsed: true } })
  })

  test('a maximize undone in the same tick leaves no baseline for a remounted group', async () => {
    vi.useFakeTimers()
    const { region, controller, writes, scope } = harness()
    await nextTick()
    // The round trip never shows the watcher a maximized (null) snapshot.
    region.toggleMaximize()
    region.toggleMaximize()
    await nextTick()
    vi.advanceTimersByTime(50)
    const written = writes.length

    // The group remounts; its first snapshot is a hydrated baseline, which is
    // never written, whatever it holds.
    const c = controller as { value: PaneGroupController | null }
    c.value = null
    await nextTick()
    const next = createPaneGroup(region.hydrate(), { axis: 'column' })
    next.containerWidth.value = 600
    next.enforceConstraints()
    next.resize(PANEL_PANE, 320)
    c.value = next
    await nextTick()
    vi.advanceTimersByTime(50)
    scope.stop()
    expect(writes.length).toBe(written)
  })
})

describe('commands', () => {
  test('the toggle and maximize commands carry parseable `when` clauses over the region keys', () => {
    usePanelCommands()
    const commands = useContributions().commands.filter((c) => PANEL_COMMAND_IDS.includes(c.id))
    expect(commands.map((c) => [c.id, c.keybinding, c.when])).toEqual([
      ['shell.togglePanels', 'mod+j', PANEL_KEY_AVAILABLE],
      ['shell.maximizePanels', 'mod+shift+j', PANEL_KEY_VISIBLE],
      ['shell.togglePanelsLeft', undefined, 'panelsLeftAvailable'],
      ['shell.maximizePanelsLeft', undefined, 'panelsLeftVisible'],
      ['shell.togglePanelsRight', undefined, 'panelsRightAvailable'],
      ['shell.maximizePanelsRight', undefined, 'panelsRightVisible'],
    ])
    for (const command of commands) expect(() => parseWhen(command.when!)).not.toThrow()
  })

  test('they drive the mounted region, and do nothing when none is mounted', async () => {
    usePanelCommands()
    const [toggle, maximize] = useContributions().commands.filter((c) =>
      PANEL_COMMAND_IDS.includes(c.id),
    )
    expect(() => toggle!.run()).not.toThrow()

    registerModule(mod('term', [panel('term.shell')]))
    const { controller, region } = harness()
    expect(useActivePanelRegion().value).toBe(region)

    toggle!.run()
    expect(panelState(controller).collapsed).toBe(true)
    toggle!.run()
    maximize!.run()
    expect(region.maximized.value).toBe(true)
  })
})

describe('chrome override', () => {
  test('hidePanels merges like the other claims', () => {
    expect(mergeShellChromeOverrides([]).hidePanels).toBe(false)
    expect(mergeShellChromeOverrides([{ hidePanels: true }, {}]).hidePanels).toBe(true)
  })
})

describe('ShellPanelRegion', () => {
  let app: App | null = null
  afterEach(() => {
    app?.unmount()
    app = null
    document.body.innerHTML = ''
  })

  function mountRegion(activeId: string, events: string[] = []) {
    const host = document.createElement('div')
    document.body.append(host)
    const panels = [panel('a.one', { title: 'One' }), panel('a.two', { title: 'Two' })]
    app = createApp({
      render: () =>
        h(ShellPanelRegion, {
          panels,
          activeId,
          onSelect: (id: string) => events.push(`select:${id}`),
          onMaximize: () => events.push('maximize'),
          onCollapse: () => events.push('collapse'),
        }),
    })
    app.mount(host)
    return host
  }

  test('draws a tab per panel and marks the active one', () => {
    const host = mountRegion('a.two')
    const tabs = [...host.querySelectorAll<HTMLElement>('[role=tab]')]
    expect(tabs.map((t) => [t.textContent?.trim(), t.getAttribute('aria-selected')])).toEqual([
      ['One', 'false'],
      ['Two', 'true'],
    ])
  })

  test('every panel stays mounted under data-panel-id; only the active one shows', () => {
    const host = mountRegion('a.one')
    const bodies = [...host.querySelectorAll<HTMLElement>('[data-panel-id]')]
    expect(bodies.map((b) => b.dataset['panelId'])).toEqual(['a.one', 'a.two'])
    expect(bodies.map((b) => b.style.display === 'none')).toEqual([false, true])
  })

  test('clicks and arrow keys report select; the button reports maximize', () => {
    const events: string[] = []
    const host = mountRegion('a.one', events)
    const tabs = [...host.querySelectorAll<HTMLElement>('[role=tab]')]
    tabs[1]!.click()
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    host.querySelector<HTMLElement>('[aria-label="Maximize panel"]')!.click()
    expect(events).toEqual(['select:a.two', 'select:a.two', 'maximize'])
  })

  test('the collapse button reports collapse', () => {
    const events: string[] = []
    const host = mountRegion('a.one', events)
    host.querySelector<HTMLElement>('[aria-label="Collapse panel"]')!.click()
    expect(events).toEqual(['collapse'])
  })
})
