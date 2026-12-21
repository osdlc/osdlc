import { describe, expect, test } from 'vitest'
import {
  BUILT_IN_PANE_INDICATORS,
  createPaneIndicatorRegistry,
  resolvePaneIndicatorStyle,
  type PaneIndicatorLayers,
} from '../src/paneIndicators.ts'

describe('createPaneIndicatorRegistry', () => {
  test('seeds the four built-in styles in menu order', () => {
    const registry = createPaneIndicatorRegistry()
    expect(registry.list().map((d) => d.id)).toEqual(['spine', 'tab', 'peek', 'rail'])
    expect(registry.get('spine')?.width).toBe(13)
    expect(registry.get('tab')?.width).toBe(21)
    expect(registry.get('peek')?.width).toBe(8)
    // `rail` declares no width, so a pane's own railWidth still wins.
    expect(registry.get('rail')?.width).toBeUndefined()
  })

  test('an app can register its own style and unregister it again', () => {
    const registry = createPaneIndicatorRegistry()
    const dispose = registry.register({ id: 'bar', label: 'Bar', width: 30 })

    expect(registry.has('bar')).toBe(true)
    expect(registry.list().at(-1)?.id).toBe('bar')

    dispose()
    expect(registry.has('bar')).toBe(false)
    expect(registry.list().map((d) => d.id)).toEqual(['spine', 'tab', 'peek', 'rail'])
  })

  test('re-registering an id replaces it without duplicating the menu entry', () => {
    const registry = createPaneIndicatorRegistry()
    registry.register({ id: 'spine', label: 'Spine', width: 16 })
    expect(registry.get('spine')?.width).toBe(16)
    expect(registry.list().filter((d) => d.id === 'spine')).toHaveLength(1)
  })

  test('can be created with no built-ins at all', () => {
    const registry = createPaneIndicatorRegistry([])
    expect(registry.list()).toEqual([])
    expect(BUILT_IN_PANE_INDICATORS).toHaveLength(4)
  })
})

describe('resolvePaneIndicatorStyle', () => {
  test('per-pane override beats every other layer', () => {
    expect(
      resolvePaneIndicatorStyle({
        override: 'tab',
        userDefault: 'peek',
        paneConfig: 'rail',
        appDefault: 'spine',
      }),
    ).toBe('tab')
  })

  test('user setting beats app configuration', () => {
    expect(
      resolvePaneIndicatorStyle({ userDefault: 'peek', paneConfig: 'rail', appDefault: 'spine' }),
    ).toBe('peek')
  })

  test('per-pane app config beats the group-wide app default', () => {
    expect(resolvePaneIndicatorStyle({ paneConfig: 'rail', appDefault: 'spine' })).toBe('rail')
  })

  test('falls through to the group app default, then the package default', () => {
    expect(resolvePaneIndicatorStyle({ appDefault: 'tab' })).toBe('tab')
    expect(resolvePaneIndicatorStyle({})).toBe('spine')
    expect(resolvePaneIndicatorStyle({ packageDefault: 'rail' })).toBe('rail')
  })

  test('null/undefined layers are skipped rather than treated as a choice', () => {
    expect(
      // `userDefault: undefined` is the point; the cast stands in for a caller without
      // exactOptionalPropertyTypes.
      resolvePaneIndicatorStyle({
        override: null,
        userDefault: undefined,
        appDefault: 'peek',
      } as unknown as PaneIndicatorLayers),
    ).toBe('peek')
  })

  test('an unregistered id falls through instead of breaking', () => {
    const known = (id: string) => ['spine', 'tab'].includes(id)
    // e.g. a persisted override naming a style the app no longer registers.
    expect(resolvePaneIndicatorStyle({ override: 'gone', userDefault: 'tab' }, known)).toBe('tab')
    // ...and if nothing in the chain is registered, the package default stands.
    expect(resolvePaneIndicatorStyle({ override: 'gone', userDefault: 'also-gone' }, known)).toBe(
      'spine',
    )
  })
})
