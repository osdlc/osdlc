import {
  BUILT_IN_PANE_INDICATORS,
  createPaneGroup,
  createPaneIndicatorPreference,
  createPaneIndicatorRegistry,
  DEFAULT_PANE_INDICATOR,
  PEEK_INDICATOR,
  RAIL_INDICATOR,
  SPINE_INDICATOR,
  TAB_INDICATOR,
  type PaneConfig,
} from '@osdlc/panes-vue'
import { expect, test } from 'vitest'

const panes: PaneConfig[] = [
  { id: 'nav', mode: 'resizable', width: 240, collapsible: true },
  { id: 'main', mode: 'flex' },
]

test('four built-in styles, with spine as the default', () => {
  expect(BUILT_IN_PANE_INDICATORS).toEqual([
    SPINE_INDICATOR,
    TAB_INDICATOR,
    PEEK_INDICATOR,
    RAIL_INDICATOR,
  ])
  expect(DEFAULT_PANE_INDICATOR).toBe('spine')
})

test('an app registers its own style and removes it again', () => {
  const registry = createPaneIndicatorRegistry()
  const dispose = registry.register({ id: 'bar', label: 'Bar', width: 30 })
  expect(registry.has('bar')).toBe(true)
  dispose()
  expect(registry.has('bar')).toBe(false)
})

test('a persisted preference outranks the pane config, and an override outranks the default', () => {
  const preference = createPaneIndicatorPreference()
  const controller = createPaneGroup(panes, { indicatorPreference: preference })
  expect(controller.indicatorStyleOf('nav')).toBe('spine')

  controller.setIndicatorDefault('tab')
  expect(controller.indicatorStyleOf('nav')).toBe('tab')

  controller.setIndicatorOverride('nav', 'peek')
  expect(controller.indicatorStyleOf('nav')).toBe('peek')
  expect(preference.overrides).toEqual({ nav: 'peek' })
})
