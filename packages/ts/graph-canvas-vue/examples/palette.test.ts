import {
  assignCategorical,
  categorical,
  ink,
  link,
  neutral,
  recencyColor,
  surface,
  type CategoricalAssignment,
  type Mode,
} from '@osdlc/graph-canvas-vue/palette'
import { expect, test } from 'vitest'

test('read the palette: with no --d-viz-* tokens set, the fallback literals answer', () => {
  // #region palette
  const mode: Mode = 'dark'
  const slots = categorical(mode) // eight colours, in a fixed order
  const overflow = neutral(mode) // for every category past the eighth
  const ground = surface(mode)
  const text = ink(mode)
  const edge = link(mode)
  // #endregion palette
  expect(slots).toHaveLength(8)
  expect(new Set([...slots, overflow, ground, text]).size).toBe(11)
  expect(edge).toMatch(/^rgba?\(/)
})

test('walk the recency ramp from oldest to newest', () => {
  // #region recency
  const oldest = recencyColor(0, 'light')
  const newest = recencyColor(1, 'light')
  // #endregion recency
  expect(oldest).not.toBe(newest)
  // Out-of-range input clamps to the ends.
  expect(recencyColor(2, 'light')).toBe(newest)
})

test('give the eight heaviest categories a slot each and the rest the neutral', () => {
  // #region categorical
  const weights = new Map([
    ['notes', 40],
    ['tasks', 12],
    ['people', 3],
  ])
  const colours: CategoricalAssignment = assignCategorical(weights, 'light')
  colours.color('notes') // the first slot
  colours.color('unseen') // not in `weights`: the neutral
  // #endregion categorical
  expect(colours.color('notes')).toBe(categorical('light')[0])
  expect(colours.color('unseen')).toBe(neutral('light'))
  expect(colours.legend.map(([name]) => name)).toEqual(['notes', 'tasks', 'people'])
})
