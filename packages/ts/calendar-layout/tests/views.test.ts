import { describe, expect, test } from 'vitest'

import { daysFrom, monthGrid, shiftAnchor, viewDays, viewHolds } from '../src/index.ts'

// 22 November 2026 is a Sunday.
const SUNDAY = '2026-11-22'

describe('viewDays', () => {
  test('a day, a week, a short week and an agenda', () => {
    expect(viewDays('day', SUNDAY)).toEqual([SUNDAY])
    expect(viewDays('week', SUNDAY)).toEqual(daysFrom('2026-11-16', 7))
    expect(viewDays('week', SUNDAY, { weekStartsOn: 0 })).toEqual(daysFrom(SUNDAY, 7))
    expect(viewDays('week', SUNDAY, { weekDays: 3 })).toEqual(daysFrom(SUNDAY, 3))
    expect(viewDays('agenda', SUNDAY)).toEqual(daysFrom(SUNDAY, 14))
    expect(viewDays('agenda', SUNDAY, { agendaDays: 0 })).toEqual([SUNDAY])
  })

  test('a month is the days of its grid', () => {
    for (const weekStartsOn of [0, 1, 6] as const) {
      const grid = monthGrid(SUNDAY, weekStartsOn)
      expect(viewDays('month', SUNDAY, { weekStartsOn })).toEqual(grid.flat().map((d) => d.day))
    }
  })
})

test.each([
  ['2026-02-10', 28],
  ['2026-08-31', 31],
  ['2026-11-01', 30],
])('the grid of %s has six weeks and its %i days', (anchor, length) => {
  for (const weekStartsOn of [0, 1] as const) {
    const grid = monthGrid(anchor, weekStartsOn)
    expect(grid.map((week) => week.length)).toEqual([7, 7, 7, 7, 7, 7])
    const inMonth = grid.flat().filter((d) => d.inMonth)
    expect(inMonth.map((d) => d.day)).toEqual(daysFrom(`${anchor.slice(0, 7)}-01`, length))
    expect(grid[0]?.some((d) => d.inMonth)).toBe(true)
  }
})

test('paging moves by what the view shows', () => {
  expect(shiftAnchor('day', '2026-03-01', -1)).toBe('2026-02-28')
  expect(shiftAnchor('week', SUNDAY, 1)).toBe('2026-11-29')
  expect(shiftAnchor('week', SUNDAY, -1, { weekDays: 3 })).toBe('2026-11-19')
  expect(shiftAnchor('month', '2026-01-31', 1)).toBe('2026-02-28')
  expect(shiftAnchor('agenda', SUNDAY, 2, { agendaDays: 10 })).toBe('2026-12-12')
})

test('viewHolds says whether today is on the page', () => {
  expect(viewHolds('day', SUNDAY, SUNDAY)).toBe(true)
  expect(viewHolds('week', '2026-11-18', SUNDAY)).toBe(true)
  expect(viewHolds('week', '2026-11-23', SUNDAY)).toBe(false)
  expect(viewHolds('week', '2026-11-25', SUNDAY, { weekDays: 3 })).toBe(false)
  expect(viewHolds('month', '2026-11-01', SUNDAY)).toBe(true)
  // October's grid ends on 8 November, but November is another page.
  expect(viewHolds('month', '2026-10-01', '2026-11-03')).toBe(false)
  expect(viewHolds('agenda', '2026-11-10', SUNDAY)).toBe(true)
})

test('every view refuses an anchor that is not a day', () => {
  for (const view of ['day', 'week', 'month', 'agenda'] as const) {
    expect(() => viewDays(view, 'nope'), view).toThrow(RangeError)
    expect(() => shiftAnchor(view, 'nope', 1), view).toThrow(RangeError)
    expect(() => viewHolds(view, 'nope', SUNDAY), view).toThrow(RangeError)
    expect(() => viewHolds(view, SUNDAY, '2026-02-30'), view).toThrow(RangeError)
  }
})
