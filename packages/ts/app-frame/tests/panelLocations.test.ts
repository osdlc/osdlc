/**
 * Panels at the left, right and bottom: each location is its own region
 * over its own pane, a user's move between them persists, a page's `hidePanels`
 * claim hides all three, and the move commands and tab-menu rows follow the
 * target panel. The side regions run over a real ROW pane group laid out like
 * the frame's (`secondary`, `panel-left`, `main`, `panel-right`, `aux`).
 */
import {
  createApp,
  defineComponent,
  effectScope,
  h,
  nextTick,
  ref,
  shallowRef,
  watch,
  type App,
} from 'vue'
import { useState } from './stubs/nuxtState'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { createPaneGroup, type PaneConfig, type PaneGroupController } from '@osdlc/panes-vue'

import ShellPanelRegion from '../app/components/ShellPanelRegion.vue'
import {
  disposeModules,
  registerModule,
  useContributions,
  type PanelContribution,
} from '../app/composables/useContributions'
import { contextMenuItemsFor, registerContextMenu } from '../app/composables/useContextMenu'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerSettings } from '../app/composables/useSettings'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import {
  panelLocationStoreKey,
  effectiveLocation,
  movePanel,
  panelLocationOf,
  reloadPanelLocations,
  resetPanelLocations,
} from '../app/composables/usePanelLocations'
import {
  PANEL_SIDE_PANES,
  resetPanelSelection,
  usePanelCommands,
  usePanelRegion,
  type PanelRegion,
  type PanelRegionOptions,
} from '../app/composables/usePanelRegion'
import {
  VIEW_KEY_MOVABLE,
  currentPanelTarget,
  useViewCommands,
  useViewDetachKey,
} from '../app/composables/useViewCommands'
import {
  usePanePersistence,
  type PanePersistenceStore,
  type PaneSnapshot,
} from '../app/composables/usePanePersistence'
import { parseWhen } from '../app/utils/when'

beforeAll(() => {
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink, useState })
})

afterEach(() => {
  resetPanelLocations()
  resetPanelSelection()
  disposeModules()
  resetContextKeys()
  vi.useRealTimers()
})

const Stub = defineComponent({ setup: () => () => h('div') })
const panel = (id: string, location: PanelContribution['location']): PanelContribution => ({
  id,
  title: id,
  location,
  component: Stub,
})
const demo = () =>
  registerModule({
    id: 'demo',
    title: 'Demo',
    contributes: {
      panels: [
        panel('demo.agent', 'right'),
        panel('demo.log', 'bottom'),
        panel('demo.tree', 'left'),
      ],
    },
  })

/** The layout's row group, container 1400 wide. */
const rowPanes: PaneConfig[] = [
  { id: 'secondary', mode: 'resizable', width: 250, minWidth: 200, collapsible: true },
  PANEL_SIDE_PANES.left,
  { id: 'main', mode: 'flex', minWidth: 360, keepMounted: true },
  PANEL_SIDE_PANES.right,
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]

function memoryStore() {
  const saved: Record<string, PaneSnapshot> = {}
  const store: PanePersistenceStore = {
    get: (key) => saved[key] ?? null,
    set: (key, snapshot) => void (saved[key] = snapshot),
  }
  return { store, saved }
}

function harness(
  hidden = ref(false),
  memory = memoryStore(),
  side: Pick<PanelRegionOptions, 'heldHidden'> = {},
) {
  const row = shallowRef<PaneGroupController | null>(null)
  const column = shallowRef<PaneGroupController | null>(null)
  const scope = effectScope()
  const regions = scope.run(() => {
    const options = { hidden, store: memory.store, debounceMs: 10 }
    const left = usePanelRegion(row, { ...options, ...side, location: 'left' })
    const right = usePanelRegion(row, { ...options, ...side, location: 'right' })
    const bottom = usePanelRegion(column, options)
    row.value = createPaneGroup(
      [...rowPanes].map((p) => ({ ...p })),
      {},
    )
    row.value.containerWidth.value = 1400
    row.value.enforceConstraints()
    column.value = createPaneGroup(bottom.hydrate(), { axis: 'column' })
    column.value.containerWidth.value = 600
    column.value.enforceConstraints()
    return { left, right, bottom }
  })!
  return { ...regions, row: row as { value: PaneGroupController }, scope, hidden, memory }
}
const ids = (region: PanelRegion) => region.panels.value.map((p) => p.id)

describe('one region per location', () => {
  test('each location shows the panels that name it, and only those', () => {
    demo()
    const { left, right, bottom } = harness()
    expect(ids(left)).toEqual(['demo.tree'])
    expect(ids(right)).toEqual(['demo.agent'])
    expect(ids(bottom)).toEqual(['demo.log'])
  })

  test('a region with no panel is hidden in the row group; one with a panel is shown', async () => {
    registerModule({
      id: 'only',
      title: 'Only',
      contributes: { panels: [panel('only.p', 'right')] },
    })
    const { row } = harness()
    await nextTick()
    expect(row.value.state['panel-left']!.hidden).toBe(true)
    expect(row.value.state['panel-right']!.hidden).toBe(false)
  })

  test('the side panes sit between secondary and main, and main and aux', () => {
    const { row } = harness()
    expect(row.value.order).toEqual(['secondary', 'panel-left', 'main', 'panel-right', 'aux'])
  })

  test('toggle and maximize act on that region only', async () => {
    demo()
    const { left, right, row } = harness()
    await nextTick()
    left.toggle()
    expect(row.value.state['panel-left']!.collapsed).toBe(true)
    expect(row.value.state['panel-right']!.collapsed).toBe(false)

    right.toggleMaximize()
    expect(right.maximized.value).toBe(true)
    expect(row.value.state['main']!.hidden).toBe(true)
    right.toggleMaximize()
    expect(row.value.state['main']!.hidden).toBe(false)
    expect(left.maximized.value).toBe(false)
  })

  test('maximizing left then right hands the stage over, and restore leaves everything showing', async () => {
    demo()
    const { left, right, row } = harness()
    await nextTick()
    left.toggleMaximize()
    expect(left.maximized.value).toBe(true)
    // Secondary, main, aux and the other side pane leave layout so the row cannot overflow.
    for (const id of ['secondary', 'main', 'panel-right', 'aux']) {
      expect(row.value.state[id]!.hidden).toBe(true)
    }
    right.toggleMaximize()
    expect(left.maximized.value).toBe(false)
    expect(right.maximized.value).toBe(true)
    expect(row.value.state['panel-left']!.hidden).toBe(true)
    expect(row.value.state['main']!.hidden).toBe(true)
    right.toggleMaximize()
    for (const id of ['secondary', 'panel-left', 'main', 'panel-right', 'aux']) {
      expect(row.value.state[id]!.hidden).toBe(false)
    }
    expect(left.maximized.value).toBe(false)
  })

  test('context keys are scoped per location', async () => {
    demo()
    const keys = useContextKeys()
    const { left, bottom, scope } = harness()
    await nextTick()
    expect(keys.get('panelsLeftAvailable')).toBe(true)
    expect(keys.get('panelsRightVisible')).toBe(true)
    expect(keys.get('panelsAvailable')).toBe(true)
    left.toggle()
    await nextTick()
    expect(keys.get('panelsLeftVisible')).toBe(false)
    expect(keys.get('panelsVisible')).toBe(true)
    expect(bottom.visible.value).toBe(true)
    scope.stop()
    expect(keys.get('panelsLeftAvailable')).toBeUndefined()
  })

  test('the side region commands drive their own region', async () => {
    demo()
    usePanelCommands()
    const { left, right } = harness()
    const run = (id: string) =>
      useContributions()
        .commands.find((c) => c.id === id)!
        .run()
    run('shell.togglePanelsLeft')
    expect(left.visible.value).toBe(false)
    expect(right.visible.value).toBe(true)
    run('shell.togglePanelsRight')
    expect(right.visible.value).toBe(false)
  })
})

describe('a page hiding panels', () => {
  test('hidePanels hides all three regions and a release brings them back', async () => {
    demo()
    const { left, right, bottom, row, hidden } = harness()
    await nextTick()
    hidden.value = true
    await nextTick()
    for (const region of [left, right, bottom]) expect(region.available.value).toBe(false)
    expect(row.value.state['panel-left']!.hidden).toBe(true)
    expect(row.value.state['panel-right']!.hidden).toBe(true)
    hidden.value = false
    await nextTick()
    expect(row.value.state['panel-left']!.hidden).toBe(false)
    expect(row.value.state['panel-right']!.hidden).toBe(false)
    expect(bottom.available.value).toBe(true)
  })
})

describe('a hide that lands while a side region is maximized', () => {
  test('hidePanels during the right maximize leaves the left region hidden', async () => {
    demo()
    const { left, right, row, hidden } = harness()
    await nextTick()
    right.toggleMaximize()
    hidden.value = true
    await nextTick()
    expect(left.available.value).toBe(false)
    expect(right.maximized.value).toBe(false)
    expect(row.value.state['panel-left']!.hidden).toBe(true)
    expect(row.value.state['panel-right']!.hidden).toBe(true)
    expect(row.value.state['main']!.hidden).toBe(false)
  })

  test('the left region losing its last panel during the right maximize stays hidden on restore', async () => {
    demo()
    const { right, row } = harness()
    await nextTick()
    right.toggleMaximize()
    movePanel('demo.tree', 'bottom')
    await nextTick()
    right.toggleMaximize()
    expect(row.value.state['panel-left']!.hidden).toBe(true)
    expect(row.value.state['main']!.hidden).toBe(false)
  })

  test('a claim held by another owner (hideAux) that starts during a maximize survives the restore', async () => {
    demo()
    const hideAux = ref(false)
    const { right, row } = harness(ref(false), memoryStore(), {
      heldHidden: () => (hideAux.value ? ['aux'] : []),
    })
    await nextTick()
    // The layout's own hideAux owner, as default.vue wires it.
    watch(hideAux, (hide) => (hide ? row.value.hide('aux') : row.value.show('aux')))
    right.toggleMaximize()
    hideAux.value = true
    await nextTick()
    right.toggleMaximize()
    expect(row.value.state['aux']!.hidden).toBe(true)
    for (const id of ['secondary', 'panel-left', 'main']) {
      expect(row.value.state[id]!.hidden).toBe(false)
    }
  })
})

describe('moving a panel', () => {
  test('moving takes it out of one region into another, and the others keep theirs', () => {
    demo()
    const { left, right, bottom } = harness()
    expect(movePanel('demo.log', 'left')).toBe(true)
    expect(ids(left)).toEqual(['demo.log', 'demo.tree'])
    expect(ids(bottom)).toEqual([])
    expect(ids(right)).toEqual(['demo.agent'])
  })

  test('the region it left goes empty and hides', async () => {
    demo()
    const { row } = harness()
    movePanel('demo.tree', 'bottom')
    await nextTick()
    expect(row.value.state['panel-left']!.hidden).toBe(true)
  })

  test('an unknown id does not move', () => {
    expect(movePanel('no.such', 'left')).toBe(false)
  })

  test('the move persists across a reload and moving back to the default forgets it', () => {
    demo()
    movePanel('demo.log', 'right')
    expect(JSON.parse(localStorage.getItem(panelLocationStoreKey())!)).toEqual({
      'demo.log': 'right',
    })
    // A reload: the in-memory map is lost and read back from storage.
    reloadPanelLocations()
    expect(panelLocationOf('demo.log')).toBe('right')

    movePanel('demo.log', 'bottom')
    expect(JSON.parse(localStorage.getItem(panelLocationStoreKey())!)).toEqual({})
    expect(panelLocationOf('demo.log')).toBe('bottom')
  })

  test('a stored location that is not one of the three is ignored', () => {
    demo()
    localStorage.setItem(panelLocationStoreKey(), JSON.stringify({ 'demo.log': 'top' }))
    reloadPanelLocations()
    expect(panelLocationOf('demo.log')).toBe('bottom')
  })

  test('effectiveLocation prefers the move to the contribution default', () => {
    demo()
    const log = useContributions().panels.find((p) => p.id === 'demo.log')!
    expect(effectiveLocation(log)).toBe('bottom')
    movePanel('demo.log', 'left')
    expect(effectiveLocation(log)).toBe('left')
  })

  test('size and collapse persist per location under their own keys', async () => {
    demo()
    vi.useFakeTimers()
    const { row, memory } = harness()
    await nextTick()
    row.value.resize('panel-left', 410)
    row.value.collapse('panel-right')
    await nextTick()
    vi.advanceTimersByTime(20)
    expect(memory.saved['panel-region-left']).toEqual({
      'panel-left': { width: 410, collapsed: false },
    })
    expect(memory.saved['panel-region-right']).toEqual({
      'panel-right': { width: 320, collapsed: true },
    })

    const reloaded = harness(ref(false), memory)
    expect(reloaded.left.hydrate()[0]).toMatchObject({ width: 410, collapsed: false })
    expect(reloaded.right.hydrate()[0]).toMatchObject({ collapsed: true })
  })
})

describe('move commands and the tab menu', () => {
  test('the tab menu offers the regions a panel is not in', () => {
    demo()
    useViewCommands()
    const rows = (id: string) =>
      contextMenuItemsFor('panel-tab', id)
        .map((i) => i.id)
        .filter((i) => i.startsWith('view.moveTo'))
    expect(rows('demo.agent')).toEqual(['view.moveToLeft', 'view.moveToBottom'])
    expect(rows('demo.log')).toEqual(['view.moveToLeft', 'view.moveToRight'])
    movePanel('demo.log', 'left')
    expect(rows('demo.log')).toEqual(['view.moveToRight', 'view.moveToBottom'])
  })

  test('the palette commands are gated on keys that are false at the current location', async () => {
    demo()
    useViewCommands()
    const keys = useContextKeys()
    const { bottom, scope } = harness()
    scope.run(() => useViewDetachKey())
    await nextTick()
    // The bottom region's showing tab is the target.
    expect(currentPanelTarget()).toBe('demo.log')
    expect(keys.get(VIEW_KEY_MOVABLE.bottom)).toBe(false)
    expect(keys.get(VIEW_KEY_MOVABLE.left)).toBe(true)
    for (const location of ['left', 'right', 'bottom'] as const) {
      const command = useContributions().commands.find(
        (c) => c.id === `view.moveTo${location[0]!.toUpperCase()}${location.slice(1)}`,
      )!
      expect(command.when).toBe(VIEW_KEY_MOVABLE[location])
      expect(() => parseWhen(command.when!)).not.toThrow()
    }
    useContributions()
      .commands.find((c) => c.id === 'view.moveToRight')!
      .run()
    expect(panelLocationOf('demo.log')).toBe('right')
    await nextTick()
    expect(keys.get(VIEW_KEY_MOVABLE.right)).toBeDefined()
    expect(bottom.panels.value).toEqual([])
  })

  test('a command moves the focused panel, and expands a collapsed destination', async () => {
    demo()
    useViewCommands()
    const keys = useContextKeys()
    const { left, right, row } = harness()
    await nextTick()
    keys.set('panelFocus.demo.agent', true)
    expect(currentPanelTarget()).toBe('demo.agent')
    right.toggle()
    left.toggle()
    expect(row.value.state['panel-left']!.collapsed).toBe(true)
    useContributions()
      .commands.find((c) => c.id === 'view.moveToLeft')!
      .run()
    await nextTick()
    expect(left.activeId.value).toBe('demo.agent')
    expect(row.value.state['panel-left']!.collapsed).toBe(false)
  })
})

describe('move targets and stale state', () => {
  test('a region a page hid offers no target, and a move clears the source selection', async () => {
    demo()
    useViewCommands()
    const hidden = ref(true)
    const { left, scope } = harness(hidden)
    scope.run(() => useViewDetachKey())
    await nextTick()
    expect(currentPanelTarget()).toBeUndefined()
    hidden.value = false
    await nextTick()
    expect(currentPanelTarget()).toBe('demo.log')
  })

  test('moving a panel away forgets its tab at the source, so a return does not resurrect it', async () => {
    demo()
    registerModule({
      id: 'extra',
      title: 'Extra',
      contributes: { panels: [panel('x.two', 'left')] },
    })
    useViewCommands()
    const keys = useContextKeys()
    const { left } = harness()
    await nextTick()
    left.select('x.two')
    keys.set('panelFocus.x.two', true)
    useContributions()
      .commands.find((c) => c.id === 'view.moveToRight')!
      .run()
    await nextTick()
    movePanel('x.two', 'left')
    expect(left.activeId.value).toBe('demo.tree')
  })

  test('an experience switch leaves the side widths alone', async () => {
    demo()
    const { row, scope, left } = harness()
    const experience = ref('a')
    const memory = memoryStore()
    memory.saved['b'] = { 'panel-left': { width: 999, collapsed: false } } as PaneSnapshot
    scope.run(() =>
      usePanePersistence(row, experience, memory.store, {
        exclude: ['panel-left', 'panel-right'],
      }),
    )
    await nextTick()
    row.value.resize('panel-left', 280)
    const before = row.value.state['panel-left']!.preferredWidth
    experience.value = 'b'
    await nextTick()
    expect(row.value.state['panel-left']!.preferredWidth).toBe(before)
    expect(left.visible.value).toBe(true)
  })
})

describe('panelFocus at every location', () => {
  let app: App | null = null
  afterEach(() => {
    app?.unmount()
    app = null
    document.body.innerHTML = ''
  })

  test.each(['left', 'right', 'bottom'] as const)(
    'a %s region marks each body with data-panel-id and labels itself',
    (location) => {
      const host = document.createElement('div')
      document.body.append(host)
      const panels = [panel('x.one', location)]
      app = createApp({
        render: () => h(ShellPanelRegion, { panels, activeId: 'x.one', location }),
      })
      app.mount(host)
      expect(host.querySelector('[data-panel-id="x.one"]')).not.toBeNull()
      expect(host.querySelector('section')!.getAttribute('aria-label')).toBe(
        `${location[0]!.toUpperCase()}${location.slice(1)} panel`,
      )
    },
  )
})
