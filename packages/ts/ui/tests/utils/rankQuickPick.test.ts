/**
 * The picker's ordering rule: recent, then frequent, then alphabetical. The
 * fixed list below is built so a one-key sort would get it wrong — the most
 * frequent row has never been dated, and the alphabetically first row is the
 * least used — so the band order is what the assertions read.
 */
import { describe, expect, test } from 'vitest'

import { rankQuickPick, quickPickMatches, type QuickPickItem } from '../../app/utils/rankQuickPick'

const ITEMS: QuickPickItem[] = [
  { id: 'squat', label: 'Back Squat', secondary: 'Quads', useCount: 40 },
  {
    id: 'bench',
    label: 'Bench Press',
    secondary: 'Chest',
    lastUsedAt: '2026-09-06T18:00:00Z',
    useCount: 12,
  },
  {
    id: 'row',
    label: 'Barbell Row',
    secondary: 'Back',
    lastUsedAt: '2026-09-07T18:00:00Z',
    useCount: 3,
  },
  { id: 'curl', label: 'Ab Wheel', secondary: 'Core' },
  { id: 'dip', label: 'Dip', secondary: 'Triceps' },
]

describe('rankQuickPick', () => {
  test('recent before frequent before alphabetical', () => {
    const order = rankQuickPick(ITEMS).map((item) => item.id)

    // Two dated rows first, newest first; then the undated 40-use row; then
    // the never-used rows by name.
    expect(order).toEqual(['row', 'bench', 'squat', 'curl', 'dip'])
  })

  test('a dated row outranks a far more frequent undated one', () => {
    const order = rankQuickPick(ITEMS).map((item) => item.id)

    expect(order.indexOf('bench')).toBeLessThan(order.indexOf('squat'))
  })

  test('a catalog with no history at all is alphabetical', () => {
    const catalog: QuickPickItem[] = [
      { id: 'c', label: 'Cycling' },
      { id: 'a', label: 'Rowing' },
      { id: 'b', label: 'Hiking' },
    ]

    expect(rankQuickPick(catalog).map((item) => item.label)).toEqual([
      'Cycling',
      'Hiking',
      'Rowing',
    ])
  })

  test('equal recency falls through to use count, then to name', () => {
    const sameInstant: QuickPickItem[] = [
      { id: 'z', label: 'Zercher Squat', lastUsedAt: '2026-09-07T12:00:00Z', useCount: 1 },
      { id: 'a', label: 'Air Squat', lastUsedAt: '2026-09-07T12:00:00Z', useCount: 1 },
      { id: 'f', label: 'Front Squat', lastUsedAt: '2026-09-07T12:00:00Z', useCount: 9 },
    ]

    expect(rankQuickPick(sameInstant).map((item) => item.id)).toEqual(['f', 'a', 'z'])
  })

  test('the query filters on label and on secondary text', () => {
    expect(rankQuickPick(ITEMS, 'ba').map((item) => item.id)).toEqual(['row', 'squat'])
    expect(rankQuickPick(ITEMS, 'triceps').map((item) => item.id)).toEqual(['dip'])
    expect(rankQuickPick(ITEMS, 'nothing-here')).toEqual([])
  })

  test('an empty query ranks everything and the input is not mutated', () => {
    const before = ITEMS.map((item) => item.id)

    expect(rankQuickPick(ITEMS, '   ')).toHaveLength(ITEMS.length)
    expect(ITEMS.map((item) => item.id)).toEqual(before)
  })

  test('an unparseable lastUsedAt drops the row out of the recent band', () => {
    const broken: QuickPickItem[] = [
      { id: 'broken', label: 'Aardvark Press', lastUsedAt: 'not a date' },
      { id: 'good', label: 'Zottegem Curl', lastUsedAt: '2026-01-01T00:00:00Z' },
    ]

    expect(rankQuickPick(broken).map((item) => item.id)).toEqual(['good', 'broken'])
  })

  test('quickPickMatches is case-insensitive and empty-query-permissive', () => {
    const item = ITEMS[1]!

    expect(quickPickMatches(item, 'BENCH')).toBe(true)
    expect(quickPickMatches(item, 'chest')).toBe(true)
    expect(quickPickMatches(item, '')).toBe(true)
    expect(quickPickMatches(item, 'squat')).toBe(false)
  })
})
