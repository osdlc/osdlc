import {
  createPaneGroup,
  DEFAULT_FIXED_WIDTH,
  type PaneConfig,
  type PaneGroupController,
} from '@osdlc/panes-vue'
import { expect, test } from 'vitest'

const panes: PaneConfig[] = [
  { id: 'nav', mode: 'resizable', width: 240, minWidth: 160, collapsible: true, title: 'Nav' },
  { id: 'main', mode: 'flex', minWidth: 320 },
  { id: 'rail', mode: 'fixed' },
]

test('a controller built outside a component drives collapse, hide and show', () => {
  const controller: PaneGroupController = createPaneGroup(panes)
  expect(controller.order).toEqual(['nav', 'main', 'rail'])

  controller.toggle('nav')
  expect(controller.state.nav!.collapsed).toBe(true)
  controller.toggle('nav')
  expect(controller.state.nav!.collapsed).toBe(false)

  controller.hide('nav')
  expect(controller.state.nav!.hidden).toBe(true)
  controller.show('nav')
  expect(controller.state.nav!.hidden).toBe(false)
})

test('a fixed pane with no width takes DEFAULT_FIXED_WIDTH', () => {
  expect(DEFAULT_FIXED_WIDTH).toBe(200)
  expect(createPaneGroup(panes).expandedWidthOf('rail')).toBe(DEFAULT_FIXED_WIDTH)
})

test('a column group is created with axis: column', () => {
  expect(createPaneGroup(panes, { axis: 'column' }).axis).toBe('column')
})
