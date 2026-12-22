import { describe, expect, test } from 'vitest'
import {
  CLOSED_TABS_LIMIT,
  moveItem,
  moveTarget,
  neighbourAfterClose,
  pushClosed,
} from '../src/module/tabList.ts'

describe('moveItem', () => {
  test('moves an item left and right without touching the input', () => {
    const list = ['a', 'b', 'c', 'd']
    expect(moveItem(list, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveItem(list, 3, 1)).toEqual(['a', 'd', 'b', 'c'])
    expect(list).toEqual(['a', 'b', 'c', 'd'])
  })

  test('an out-of-range or empty move returns an unchanged copy', () => {
    const list = ['a', 'b']
    expect(moveItem(list, 1, 1)).toEqual(['a', 'b'])
    expect(moveItem(list, -1, 0)).toEqual(['a', 'b'])
    expect(moveItem(list, 0, 2)).toEqual(['a', 'b'])
    expect(moveItem(list, 0, 0)).not.toBe(list)
  })
})

describe('moveTarget', () => {
  test('steps one place and stops at the ends', () => {
    expect(moveTarget(1, 1, 3)).toBe(2)
    expect(moveTarget(1, -1, 3)).toBe(0)
    expect(moveTarget(2, 1, 3)).toBeNull()
    expect(moveTarget(0, -1, 3)).toBeNull()
    expect(moveTarget(-1, 1, 3)).toBeNull()
  })
})

describe('neighbourAfterClose', () => {
  test('prefers the tab to the right, then the left, then none', () => {
    // Closed 'b' at index 1 of a, b, c.
    expect(neighbourAfterClose(['a', 'c'], 1)).toBe('c')
    // Closed 'c' at index 2.
    expect(neighbourAfterClose(['a', 'b'], 2)).toBe('b')
    expect(neighbourAfterClose([], 0)).toBeUndefined()
  })
})

describe('pushClosed', () => {
  test('pushes newest last and keeps the newest up to the limit', () => {
    expect(pushClosed(['a'], ['b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(pushClosed(['a', 'b'], ['c'], 2)).toEqual(['b', 'c'])
    const many = Array.from({ length: CLOSED_TABS_LIMIT + 5 }, (_, i) => i)
    expect(pushClosed([], many)).toHaveLength(CLOSED_TABS_LIMIT)
    expect(pushClosed([], many).at(-1)).toBe(CLOSED_TABS_LIMIT + 4)
  })
})
