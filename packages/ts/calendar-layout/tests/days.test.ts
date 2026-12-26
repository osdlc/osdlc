import { describe, expect, test } from 'vitest'

import {
  addDays,
  addMonths,
  daysBetween,
  daysFrom,
  isDay,
  localeWeekStart,
  startOfMonth,
  startOfWeek,
  weekdayOf,
} from '../src/index.ts'

describe('days', () => {
  test('a day is a date the calendar has', () => {
    expect(isDay('2028-02-29')).toBe(true)
    for (const value of ['2026-02-29', '2026-13-01', '2026-2-3', '2026-11-22T10:00', '', null, 5])
      expect(isDay(value), String(value)).toBe(false)
  })

  test('steps cross months, years and clock changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(daysFrom('2026-10-31', 3)).toEqual(['2026-10-31', '2026-11-01', '2026-11-02'])
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2)
    expect(daysBetween('2026-03-09', '2026-03-07')).toBe(-2)
  })

  test('something that is not a day is refused', () => {
    for (const day of ['tomorrow', '2026-02-30']) {
      expect(() => addDays(day, 1), day).toThrow(RangeError)
      expect(() => startOfMonth(day), day).toThrow(RangeError)
      expect(() => daysFrom(day, 0), day).toThrow(RangeError)
    }
  })

  test.each([
    ['2026-01-31', 1, '2026-02-28'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2026-03-31', -1, '2026-02-28'],
    ['2026-12-15', 1, '2027-01-15'],
    ['2026-01-15', -13, '2024-12-15'],
  ])('%s and %i months is %s', (day, count, expected) => {
    expect(addMonths(day, count)).toBe(expected)
  })

  test.each([
    ['2026-11-22', 0, '2026-11-22'],
    ['2026-11-22', 1, '2026-11-16'],
    ['2026-11-22', 6, '2026-11-21'],
    ['2026-11-23', 1, '2026-11-23'],
    ['2027-01-01', 1, '2026-12-28'],
  ] as const)('the week of %s from weekday %i starts on %s', (day, weekStartsOn, expected) => {
    expect(startOfWeek(day, weekStartsOn)).toBe(expected)
    expect(weekdayOf(expected)).toBe(weekStartsOn)
  })

  test('a month starts on its first', () => {
    expect(startOfMonth('2026-11-22')).toBe('2026-11-01')
  })

  test('the week start of a locale', () => {
    expect(localeWeekStart('en-US')).toBe(0)
    expect(localeWeekStart('de-DE')).toBe(1)
    expect(localeWeekStart('ar-EG')).toBe(6)
    expect(localeWeekStart('not a locale')).toBe(1)
    expect([0, 1, 5, 6]).toContain(localeWeekStart())
  })
})
