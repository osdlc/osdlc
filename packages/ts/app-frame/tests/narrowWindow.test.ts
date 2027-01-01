/**
 * A narrow window folds the side panes for as long as it is narrow, and what is
 * saved stays what the user chose.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
import { createPaneGroup, type PaneConfig } from '@osdlc/panes-vue'
import { closePaneDrawer, usePaneCommands } from '../app/composables/usePaneCommands'
import { usePanePersistence, type PaneSnapshot } from '../app/composables/usePanePersistence'
import { NARROW_WINDOW_WIDTH, useNarrowWindow } from '../app/composables/useNarrowWindow'

const globals = globalThis as Record<string, unknown>
afterEach(() => {
  delete globals.usePlatform
  vi.unstubAllGlobals()
})

const base: PaneConfig[] = [
  { id: 'secondary', mode: 'resizable', width: 250, minWidth: 200, collapsible: true },
  { id: 'main', mode: 'flex', minWidth: 360 },
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]

describe('useNarrowWindow', () => {
  test('follows the media query and stops with its scope', () => {
    const listeners = new Set<() => void>()
    const query = {
      matches: false,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }
    const matchMedia = vi.fn(() => query)
    vi.stubGlobal('window', { matchMedia })
    const scope = effectScope()
    const narrow = scope.run(() => useNarrowWindow())!
    expect(matchMedia).toHaveBeenCalledWith(`not all and (min-width: ${NARROW_WINDOW_WIDTH}px)`)
    expect(narrow.value).toBe(false)
    query.matches = true
    for (const listener of listeners) listener()
    expect(narrow.value).toBe(true)
    scope.stop()
    expect(listeners.size).toBe(0)
  })
})

describe('drawers and the saved layout', () => {
  test('narrowing, a drawer, an experience switch and widening save no fold', async () => {
    globals.usePlatform = () => ({ commands: [] })
    const saved = new Map<string, PaneSnapshot>([
      [
        'notes',
        { secondary: { width: 320, collapsed: false }, aux: { width: 300, collapsed: true } },
      ],
    ])
    const experience = ref('notes')
    const controller = shallowRef()
    const scope = effectScope()
    scope.run(() => {
      const persistence = usePanePersistence(
        controller,
        experience,
        { get: (key) => saved.get(key) ?? null, set: (key, value) => void saved.set(key, value) },
        { debounceMs: 0 },
      )
      controller.value = createPaneGroup(persistence.hydrate(base))
      usePaneCommands(controller)
    })
    const ctl = controller.value!
    ctl.containerWidth.value = 1200
    const before = structuredClone(saved.get('notes'))

    ctl.drawers.value = true
    ctl.containerWidth.value = 507
    ctl.enforceConstraints()
    ctl.toggle('secondary')
    await nextTick()
    expect(ctl.peeking.value).toBe('secondary')
    closePaneDrawer()
    expect(ctl.peeking.value).toBeNull()

    experience.value = 'polish'
    await nextTick()
    expect(ctl.peeking.value, 'a switch opens no drawer').toBeNull()
    experience.value = 'notes'
    await nextTick()

    ctl.drawers.value = false
    ctl.containerWidth.value = 1200
    ctl.enforceConstraints()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(saved.get('notes')).toEqual(before)
    expect(ctl.isFolded('secondary')).toBe(false)
    expect(ctl.state.secondary!.width).toBe(320)
    expect(ctl.isFolded('aux')).toBe(true)
    scope.stop()
  })

  test('closePaneDrawer leaves a wide window alone', () => {
    globals.usePlatform = () => ({ commands: [] })
    const ctl = createPaneGroup(base.map((p) => ({ ...p, collapsed: p.id === 'aux' })))
    const scope = effectScope()
    scope.run(() => usePaneCommands(shallowRef(ctl)))
    ctl.setPeeking('aux')
    closePaneDrawer()
    expect(ctl.peeking.value).toBe('aux')
    scope.stop()
  })
})
