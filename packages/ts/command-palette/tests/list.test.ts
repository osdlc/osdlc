import { describe, expect, test, vi } from 'vitest'

import {
  filterGroups,
  resultCountText,
  settleActive,
  stepActive,
  topHit,
  type PaletteGroup,
} from '../src/index.ts'

const GROUPS: PaletteGroup[] = [
  {
    label: 'Actions',
    items: [
      { key: 'fix', label: 'Fix issues', trailingText: 'With Undo' },
      { key: 'new', label: 'New task' },
    ],
  },
  { label: 'Pages', items: [{ key: 'home', label: 'Home' }] },
]
const keys = (groups: readonly PaletteGroup[]) => groups.map((g) => g.items.map((i) => i.key))

describe('filterGroups', () => {
  test('matches the label or trailing text in any case, and drops empty groups', () => {
    expect(keys(filterGroups(GROUPS, ' NEW '))).toEqual([['new']])
    expect(keys(filterGroups(GROUPS, 'undo'))).toEqual([['fix']])
    expect(filterGroups(GROUPS, 'undo')[0]!.label).toBe('Actions')
    expect(filterGroups(GROUPS, 'zzz')).toEqual([])
  })

  test('a blank query keeps every row', () => {
    expect(filterGroups(GROUPS, '  ')).toBe(GROUPS)
  })

  test('`none` shows rows the query does not match', () => {
    expect(filterGroups(GROUPS, 'zzz', 'none')).toBe(GROUPS)
  })

  test('a ranker gets the query as typed, blank included, and its answer is shown as given', () => {
    const ranked = [{ items: [{ key: 'x', label: 'X' }] }]
    const ranker = vi.fn(() => ranked)
    expect(filterGroups(GROUPS, ' q', ranker)).toBe(ranked)
    expect(filterGroups(GROUPS, '', ranker)).toBe(ranked)
    expect(ranker.mock.calls).toEqual([
      [GROUPS, ' q'],
      [GROUPS, ''],
    ])
  })
})

describe('the active row', () => {
  const row = (key: string, disabled = false) => ({ key, label: key, disabled })
  const items = [row('a', true), row('b'), row('c', true), row('d'), row('e', true)]

  test('the top hit is the first row that can be chosen', () => {
    expect(topHit(items)).toBe('b')
    expect(topHit([row('a', true)])).toBeNull()
    expect(topHit([])).toBeNull()
  })

  test('a step skips disabled rows and wraps at both ends', () => {
    expect(stepActive(items, 'b', 1)).toBe('d')
    expect(stepActive(items, 'd', 1)).toBe('b')
    expect(stepActive(items, 'd', -1)).toBe('b')
    expect(stepActive(items, 'b', -1)).toBe('d')
  })

  test('with nothing active, a step enters from the end it comes from', () => {
    const enabled = [row('a'), row('b'), row('c')]
    expect(stepActive(enabled, null, 1)).toBe('a')
    expect(stepActive(enabled, null, -1)).toBe('c')
    expect(stepActive(enabled, 'gone', -1)).toBe('c')
  })

  test('a step stays on the only row that can be chosen, and finds none when all are disabled', () => {
    expect(stepActive([row('a'), row('b', true)], 'a', 1)).toBe('a')
    expect(stepActive([row('a', true)], 'a', 1)).toBeNull()
    expect(stepActive([], null, -1)).toBeNull()
  })

  test('new rows keep the active row while it can be chosen, unless they were ranked again', () => {
    expect(settleActive(items, 'd')).toBe('d')
    expect(settleActive(items, 'gone')).toBe('b')
    expect(settleActive(items, 'c')).toBe('b')
    expect(settleActive(items, 'd', true)).toBe('b')
  })
})

test('the result count reads as a sentence would', () => {
  expect([0, 1, 5].map(resultCountText)).toEqual(['No matches', '1 result', '5 results'])
})
