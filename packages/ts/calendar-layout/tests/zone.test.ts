import { describe, expect, test } from 'vitest'

import { dayAt, dayBounds, instantAt } from '../src/index.ts'
import { AUTUMN, DAY, HOUR, iso, SPRING, ZONE } from './helpers.ts'

const hoursIn = (day: string, zone: string) => {
  const { start, end } = dayBounds(day, zone)
  return (end - start) / HOUR
}

describe('zone', () => {
  test('a day begins at midnight in its zone', () => {
    expect(iso(instantAt(DAY, 0, ZONE))).toBe('2026-11-22T06:00:00.000Z')
    expect(iso(instantAt(DAY, 0, 'Asia/Tokyo'))).toBe('2026-11-21T15:00:00.000Z')
    expect(dayAt(Date.parse('2026-11-22T05:59:59.999Z'), ZONE)).toBe('2026-11-21')
    expect(dayAt(Date.parse('2026-11-22T06:00:00Z'), ZONE)).toBe('2026-11-22')
  })

  test('a day that changes the clocks is shorter or longer', () => {
    expect(hoursIn(SPRING, ZONE)).toBe(23)
    expect(hoursIn(AUTUMN, ZONE)).toBe(25)
    expect(hoursIn('2026-10-04', 'Australia/Lord_Howe')).toBe(23.5)
    for (const day of ['2026-03-07', '2026-03-09', '2026-10-31', '2026-11-02'])
      expect(hoursIn(day, ZONE), day).toBe(24)
  })

  test('a skipped time lands as far after the change', () => {
    expect(iso(instantAt(SPRING, 150, ZONE))).toBe('2026-03-08T08:30:00.000Z')
  })

  test('a repeated time is the first of the two', () => {
    expect(iso(instantAt(AUTUMN, 90, ZONE))).toBe('2026-11-01T06:30:00.000Z')
  })

  test('a day whose midnight is skipped begins at its first instant', () => {
    // Clocks in Cairo went from 00:00 to 01:00 on 26 April 2024.
    expect(iso(dayBounds('2024-04-26', 'Africa/Cairo').start)).toBe('2024-04-25T22:00:00.000Z')
    expect(hoursIn('2024-04-26', 'Africa/Cairo')).toBe(23)
  })

  test('a day a zone never had is empty', () => {
    // Samoa crossed the date line, from 29 to 31 December 2011.
    expect(hoursIn('2011-12-30', 'Pacific/Apia')).toBe(0)
  })

  test('an unknown zone is refused', () => {
    expect(() => dayBounds(DAY, 'Mars/Olympus')).toThrow(RangeError)
  })
})
