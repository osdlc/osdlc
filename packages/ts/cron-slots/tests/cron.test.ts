import { describe, expect, test } from 'vitest'
import { CronParseError, nextSlot, parseCron, prevSlot } from '../src/cron.ts'

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())
const next = (expr: string, after: string, tz = 'UTC'): string | null =>
  iso(nextSlot(parseCron(expr), Date.parse(after), tz))

describe('parseCron', () => {
  test.each([
    ['', 'expected 5 fields'],
    ['* * * *', 'expected 5 fields'],
    ['60 * * * *', 'outside'],
    ['* 24 * * *', 'outside'],
    ['* * 0 * *', 'outside'],
    ['* * * 13 *', 'outside'],
    ['*/0 * * * *', 'bad step'],
    ['5-1 * * * *', 'runs backwards'],
    ['* * * * sat-sun', 'runs backwards'],
    ['70-80 * * * *', 'outside'],
    ['* * * foo *', 'unrecognised'],
    ['1,,2 * * * *', 'malformed'],
  ])('rejects %j', (expr, message) => {
    expect(() => parseCron(expr)).toThrow(CronParseError)
    expect(() => parseCron(expr)).toThrow(message)
  })

  test('expands lists, ranges, steps and names', () => {
    const s = parseCron('0,30 9-17/4 1,15 jan-mar mon-fri')
    expect([...s.minutes]).toEqual([0, 30])
    expect([...s.hours]).toEqual([9, 13, 17])
    expect([...s.daysOfMonth]).toEqual([1, 15])
    expect([...s.months]).toEqual([1, 2, 3])
    expect([...s.daysOfWeek]).toEqual([1, 2, 3, 4, 5])
  })

  test('weekday 7 is Sunday; a bare start with a step runs to the field max', () => {
    expect([...parseCron('* * * * 7').daysOfWeek]).toEqual([0])
    expect([...parseCron('50/5 * * * *').minutes]).toEqual([50, 55])
  })
})

describe('nextSlot (UTC)', () => {
  test('is strictly after the given instant', () => {
    expect(next('*/15 * * * *', '2026-05-01T10:15:00Z')).toBe('2026-05-01T10:30:00.000Z')
    expect(next('*/15 * * * *', '2026-05-01T10:14:59Z')).toBe('2026-05-01T10:15:00.000Z')
  })

  test('rolls over day, month and year', () => {
    expect(next('0 0 * * *', '2026-12-31T23:59:00Z')).toBe('2027-01-01T00:00:00.000Z')
  })

  test('month-end: day 31 skips short months', () => {
    expect(next('0 12 31 * *', '2026-01-31T12:00:00Z')).toBe('2026-03-31T12:00:00.000Z')
    expect(next('0 12 31 * *', '2026-04-01T00:00:00Z')).toBe('2026-05-31T12:00:00.000Z')
  })

  test('leap day waits for the next leap year', () => {
    expect(next('0 0 29 2 *', '2026-03-01T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z')
  })

  test('an impossible date never matches', () => {
    expect(next('0 0 31 2 *', '2026-01-01T00:00:00Z')).toBeNull()
  })

  test('weekday expressions (2026-05-01 is a Friday)', () => {
    expect(next('0 9 * * mon-fri', '2026-05-01T09:00:00Z')).toBe('2026-05-04T09:00:00.000Z')
    expect(next('0 9 * * sun', '2026-05-01T00:00:00Z')).toBe('2026-05-03T09:00:00.000Z')
  })

  test('restricted day-of-month and day-of-week match on either', () => {
    // the 13th or any Friday
    expect(next('0 0 13 * fri', '2026-05-01T00:00:00Z')).toBe('2026-05-08T00:00:00.000Z')
    expect(next('0 0 13 * fri', '2026-05-09T00:00:00Z')).toBe('2026-05-13T00:00:00.000Z')
  })
})

test('a time that is not valid is refused by name', () => {
  const spec = parseCron('* * * * *')
  expect(() => nextSlot(spec, Number.NaN, 'UTC')).toThrow(
    new RangeError('after is not a valid time'),
  )
  expect(() => prevSlot(spec, -8.64e15, 'UTC')).toThrow(new RangeError('now is not a valid time'))
  expect(() => prevSlot(spec, Infinity, 'UTC')).toThrow(new RangeError('now is not a valid time'))
})

describe('day-of-month and day-of-week', () => {
  test('dom * with a restricted dow is an AND (every Friday)', () => {
    expect(next('0 0 * * fri', '2026-05-01T00:00:00Z')).toBe('2026-05-08T00:00:00.000Z')
  })

  test('dom */2 is restricted for the OR rule, like dom 1-31/2', () => {
    // unlike Vixie cron: both fields are restricted, so a day matches on either;
    // the 3rd is odd, so it matches although it is a Sunday
    expect(next('0 0 */2 * mon', '2026-05-02T00:00:00Z')).toBe('2026-05-03T00:00:00.000Z')
  })
})

describe('prevSlot', () => {
  const NY = 'America/New_York'
  const prev = (expr: string, at: string, tz = 'UTC'): string | null =>
    iso(prevSlot(parseCron(expr), Date.parse(at), tz))

  test('is at or before the given instant', () => {
    expect(prev('*/15 * * * *', '2026-05-01T10:15:00Z')).toBe('2026-05-01T10:15:00.000Z')
    expect(prev('*/15 * * * *', '2026-05-01T10:14:59Z')).toBe('2026-05-01T10:00:00.000Z')
  })

  test('crosses month ends and finds nothing for an impossible date', () => {
    expect(prev('0 12 31 * *', '2026-05-01T00:00:00Z')).toBe('2026-03-31T12:00:00.000Z')
    expect(prev('0 0 31 2 *', '2026-05-01T00:00:00Z')).toBeNull()
  })

  test('agrees with the fall-back rules', () => {
    expect(prev('*/30 * * * *', '2026-11-01T06:10:00Z', NY)).toBe('2026-11-01T06:00:00.000Z')
    expect(prev('45 * * * *', '2026-11-01T06:10:00Z', NY)).toBe('2026-11-01T05:45:00.000Z')
    expect(prev('30 1 * * *', '2026-11-01T06:10:00Z', NY)).toBe('2026-11-01T05:30:00.000Z')
    expect(prev('30 1 * * *', '2026-11-01T06:40:00Z', NY)).toBe('2026-11-01T05:30:00.000Z')
  })
})

describe('nextSlot across daylight saving', () => {
  const NY = 'America/New_York'
  const LON = 'Europe/London'

  test('New York spring forward: 02:30 does not exist and fires at 03:00 EDT', () => {
    expect(next('30 2 * * *', '2026-03-08T00:00:00Z', NY)).toBe('2026-03-08T07:00:00.000Z')
    expect(next('30 2 * * *', '2026-03-08T07:00:00Z', NY)).toBe('2026-03-09T06:30:00.000Z')
  })

  test('New York spring forward: a skipped run of slots collapses to one', () => {
    const spec = parseCron('*/30 2-3 * * *')
    const s1 = nextSlot(spec, Date.parse('2026-03-08T06:29:00Z'), NY)
    expect(iso(s1)).toBe('2026-03-08T07:00:00.000Z')
    expect(iso(nextSlot(spec, s1!, NY))).toBe('2026-03-08T07:30:00.000Z')
  })

  test('New York fall back: 01:30 fires once, at the first occurrence', () => {
    expect(next('30 1 * * *', '2026-11-01T00:00:00Z', NY)).toBe('2026-11-01T05:30:00.000Z')
    expect(next('30 1 * * *', '2026-11-01T05:30:00Z', NY)).toBe('2026-11-02T06:30:00.000Z')
    // from inside the repeated hour, the second 01:30 (06:30Z) is not a new slot
    expect(next('30 1 * * *', '2026-11-01T06:10:00Z', NY)).toBe('2026-11-02T06:30:00.000Z')
  })

  test('London spring forward: 01:30 does not exist and fires at 02:00 BST', () => {
    expect(next('30 1 * * *', '2026-03-28T00:00:00Z', LON)).toBe('2026-03-28T01:30:00.000Z')
    expect(next('30 1 * * *', '2026-03-28T02:00:00Z', LON)).toBe('2026-03-29T01:00:00.000Z')
  })

  test('London fall back: 01:30 fires once, at the first occurrence', () => {
    expect(next('30 1 * * *', '2026-10-24T12:00:00Z', LON)).toBe('2026-10-25T00:30:00.000Z')
    expect(next('30 1 * * *', '2026-10-25T00:30:00Z', LON)).toBe('2026-10-26T01:30:00.000Z')
  })

  test('a sub-daily entry runs on real elapsed time through the repeated hour', () => {
    // 05:00Z is 01:00 EDT; the repeated 01:00 EST (06:00Z) is a second slot
    expect(next('0 * * * *', '2026-11-01T05:00:00Z', NY)).toBe('2026-11-01T06:00:00.000Z')
    expect(next('0 * * * *', '2026-11-01T06:00:00Z', NY)).toBe('2026-11-01T07:00:00.000Z')
    expect(next('*/30 * * * *', '2026-11-01T05:30:00Z', NY)).toBe('2026-11-01T06:00:00.000Z')
    expect(next('*/30 * * * *', '2026-11-01T06:10:00Z', NY)).toBe('2026-11-01T06:30:00.000Z')
    expect(next('*/30 * * * *', '2026-11-01T06:30:00Z', NY)).toBe('2026-11-01T07:00:00.000Z')
    // a list of hours is multi-hour too
    expect(next('30 1,3 * * *', '2026-11-01T05:30:00Z', NY)).toBe('2026-11-01T06:30:00.000Z')
  })

  test('a single-hour entry collapses the repeated reading to one slot', () => {
    expect(next('0 1 * * *', '2026-11-01T05:00:00Z', NY)).toBe('2026-11-02T06:00:00.000Z')
    expect(next('*/30 1 * * *', '2026-11-01T05:30:00Z', NY)).toBe('2026-11-02T06:00:00.000Z')
  })

  test('an unknown zone is rejected', () => {
    expect(() => next('* * * * *', '2026-05-01T00:00:00Z', 'Mars/Olympus')).toThrow(RangeError)
  })
})
