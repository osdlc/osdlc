import { describe, expect, test } from 'vitest'

import {
  formatPropertyDate,
  formatPropertyDateTime,
  propertyDateTimePattern,
  propertyDateTimeToIso,
} from '../../app/utils/propertyDate'

const TZ = 'America/Chicago'

describe('a date and time keeps the form the note wrote it in', () => {
  test.each([
    ['2026-09-22T09:30', 'YYYY-MM-DDTHH:mm'],
    ['2026-09-22 09:30:00', 'YYYY-MM-DD HH:mm:ss'],
    ['2026-09-22T14:30:00Z', 'YYYY-MM-DDTHH:mm:ssZ'],
    ['2026-09-22T09:30+02:00', 'YYYY-MM-DDTHH:mm+02:00'],
  ])('%s is written as %s', (stored, pattern) => {
    expect(propertyDateTimePattern(stored)).toBe(pattern)
  })

  test.each([
    '2026-09-22T09:30',
    '2026-09-22 09:30:00',
    '2026-09-22T14:30:00Z',
    '2026-09-22T09:30+02:00',
  ])('%s round-trips unchanged', (stored) => {
    const iso = propertyDateTimeToIso(stored, TZ)!
    expect(formatPropertyDateTime(iso, TZ, propertyDateTimePattern(stored)!)).toBe(stored)
  })

  test('a value with no zone is local time in the zone, never UTC', () => {
    expect(propertyDateTimeToIso('2026-09-22T09:30', TZ)).toBe('2026-09-22T14:30:00.000Z')
    expect(formatPropertyDateTime('2026-09-22T14:30:00.000Z', TZ, 'YYYY-MM-DDTHH:mm')).toBe(
      '2026-09-22T09:30',
    )
  })
})

describe('a value with no zone near a daylight-saving change', () => {
  // Chicago springs forward at 02:00 on 2026-03-08 and falls back at 02:00 on 2026-11-01.
  test.each([
    ['2026-03-08T03:30', '2026-03-08T08:30:00.000Z'],
    ['2026-03-08T07:30', '2026-03-08T12:30:00.000Z'],
    ['2026-11-01T03:00', '2026-11-01T09:00:00.000Z'],
    ['2026-11-01T03:30', '2026-11-01T09:30:00.000Z'],
  ])('%s is read at the offset in force at that wall clock', (stored, iso) => {
    expect(propertyDateTimeToIso(stored, TZ)).toBe(iso)
    expect(formatPropertyDateTime(iso, TZ, propertyDateTimePattern(stored)!)).toBe(stored)
  })
})

describe('a new value takes the host format', () => {
  test('a date', () => {
    expect(formatPropertyDate('2026-10-01', 'DD/MM/YYYY')).toBe('01/10/2026')
  })
  test('a date and time', () => {
    expect(formatPropertyDateTime('2026-10-01T15:00:00Z', TZ, 'YYYY-MM-DD HH:mm')).toBe(
      '2026-10-01 10:00',
    )
  })
})

describe('a stored date and time that names no real instant', () => {
  test('impossible fields are null, not rolled into a different date', () => {
    expect(propertyDateTimeToIso('2026-02-30T10:00', 'UTC')).toBeNull()
    expect(propertyDateTimeToIso('2026-09-22T25:70', 'UTC')).toBeNull()
    expect(propertyDateTimeToIso('2026-13-01T10:00Z', 'UTC')).toBeNull()
    expect(propertyDateTimeToIso('2026-04-31 10:00', TZ)).toBeNull()
    expect(propertyDateTimeToIso('2026-09-22T09:30:60', TZ)).toBeNull()
    // A leap day is real.
    expect(propertyDateTimeToIso('2028-02-29T10:00Z', 'UTC')).toBe('2028-02-29T10:00:00.000Z')
  })
})

describe('local times near a daylight-saving change', () => {
  // Chicago springs forward on 2026-03-08 and falls back on 2026-11-01, both at 02:00 local.
  test.each([
    ['2026-03-08T03:30', '2026-03-08T08:30:00.000Z'],
    ['2026-03-08T07:30', '2026-03-08T12:30:00.000Z'],
    ['2026-11-01T03:00', '2026-11-01T09:00:00.000Z'],
    ['2026-11-01T05:30', '2026-11-01T11:30:00.000Z'],
  ])('%s reads as the instant that wall clock shows', (stored, iso) => {
    expect(propertyDateTimeToIso(stored, TZ)).toBe(iso)
    expect(formatPropertyDateTime(iso, TZ, propertyDateTimePattern(stored)!)).toBe(stored)
  })
})

describe('a local time the spring-forward gap skips', () => {
  // 02:30 never shows on the clock that day; it is read forward, as 03:30 after the change.
  test.each([
    ['2026-03-08T02:30', 'America/Chicago', '2026-03-08T08:30:00.000Z'],
    ['2026-03-29T02:30', 'Europe/Berlin', '2026-03-29T01:30:00.000Z'],
  ])('%s in %s moves forward to the hour after the change', (stored, zone, iso) => {
    expect(propertyDateTimeToIso(stored, zone)).toBe(iso)
  })
})

test('a local time a fall-back change repeats is the first of the two', () => {
  expect(propertyDateTimeToIso('2026-10-25T02:30', 'Europe/Berlin')).toBe(
    '2026-10-25T00:30:00.000Z',
  )
})

test('a year below 100 is not read as one in the 1900s', () => {
  expect(propertyDateTimeToIso('0026-09-07T07:30', TZ)).toBeNull()
  expect(propertyDateTimeToIso('0026-09-07T07:30Z', TZ)).toBeNull()
})
