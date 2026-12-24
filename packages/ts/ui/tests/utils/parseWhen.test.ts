/**
 * `parseWhen` in a fixed pair of zones, from a fixed `now`, so the day
 * boundary is the thing under test rather than the machine's clock.
 *
 * `NOW` is 2026-09-07T02:30:00Z. In Chicago (CDT, UTC-5) that is still
 * 2026-09-06 21:30; in Tokyo (UTC+9) it is already 2026-09-07 11:30. The same
 * text therefore has to land on different UTC days depending on the zone,
 * which is why the timezone is passed in rather than taken from the device.
 */
import { describe, expect, test } from 'vitest'

import { formatZonedWhen, parseWhen } from '../../app/utils/parseWhen'

const NOW = new Date('2026-09-07T02:30:00Z')
const CHICAGO = { timezone: 'America/Chicago', now: NOW }
const TOKYO = { timezone: 'Asia/Tokyo', now: NOW }

describe('parseWhen — now and relative offsets', () => {
  test('empty text and "now" are the current instant', () => {
    expect(parseWhen('', CHICAGO)).toBe('2026-09-07T02:30:00Z')
    expect(parseWhen('now', CHICAGO)).toBe('2026-09-07T02:30:00Z')
  })

  test('-1d keeps the wall clock and steps a calendar day back', () => {
    expect(parseWhen('-1d', CHICAGO)).toBe('2026-09-06T02:30:00Z')
  })

  test('hours and minutes step the instant, in either direction', () => {
    expect(parseWhen('+2h', CHICAGO)).toBe('2026-09-07T04:30:00Z')
    expect(parseWhen('-30m', CHICAGO)).toBe('2026-09-07T02:00:00Z')
    expect(parseWhen('-90s', CHICAGO)).toBe('2026-09-07T02:28:30Z')
  })

  test('-1w is seven calendar days', () => {
    expect(parseWhen('-1w', CHICAGO)).toBe('2026-08-31T02:30:00Z')
  })

  test('a calendar day across a daylight-saving change is 23 hours, an hour offset is not', () => {
    // Chicago moves to CDT at 02:00 local on 2026-03-08. `now` is 22:00 local
    // on the 8th (CDT, UTC-5); the same clock time on the 7th is CST (UTC-6).
    const springForward = { timezone: 'America/Chicago', now: new Date('2026-03-09T03:00:00Z') }

    expect(parseWhen('-1d', springForward)).toBe('2026-03-08T04:00:00Z')
    expect(parseWhen('-24h', springForward)).toBe('2026-03-08T03:00:00Z')
  })
})

describe('parseWhen — day words', () => {
  test('yesterday 7pm reads in the person’s zone, not the device’s', () => {
    // 19:00 on 2026-09-05 in Chicago is midnight UTC on the 6th.
    expect(parseWhen('yesterday 7pm', CHICAGO)).toBe('2026-09-06T00:00:00Z')
  })

  test('a bare day word keeps the current clock time', () => {
    expect(parseWhen('yesterday', CHICAGO)).toBe(parseWhen('-1d', CHICAGO))
    expect(parseWhen('today', CHICAGO)).toBe('2026-09-07T02:30:00Z')
  })

  test('tomorrow takes a 24-hour clock too', () => {
    expect(parseWhen('tomorrow 06:00', CHICAGO)).toBe('2026-09-07T11:00:00Z')
  })
})

describe('parseWhen — ISO strings', () => {
  test('a wall clock with no zone is read in the person’s zone', () => {
    expect(parseWhen('2026-09-07T07:30', CHICAGO)).toBe('2026-09-07T12:30:00Z')
    expect(parseWhen('2026-09-07 07:30:15', CHICAGO)).toBe('2026-09-07T12:30:15Z')
  })

  test('a date on its own is midnight in the zone', () => {
    expect(parseWhen('2026-09-07', CHICAGO)).toBe('2026-09-07T05:00:00Z')
  })

  test('an explicit offset is already absolute and the zone is ignored', () => {
    expect(parseWhen('2026-09-07T07:30:00Z', CHICAGO)).toBe('2026-09-07T07:30:00Z')
    expect(parseWhen('2026-09-07T07:30:00Z', TOKYO)).toBe('2026-09-07T07:30:00Z')
    expect(parseWhen('2026-09-07T09:30:00+02:00', CHICAGO)).toBe('2026-09-07T07:30:00Z')
  })

  test('an out-of-range field is refused rather than normalised', () => {
    expect(parseWhen('2026-13-07', CHICAGO)).toBeNull()
    expect(parseWhen('2026-09-32', CHICAGO)).toBeNull()
    expect(parseWhen('2026-09-07T25:00', CHICAGO)).toBeNull()
  })

  test('a day past the end of its month is refused, not rolled into the next', () => {
    expect(parseWhen('2026-02-31', CHICAGO)).toBeNull()
    expect(parseWhen('2026-04-31 10:00', CHICAGO)).toBeNull()
    expect(parseWhen('2026-02-31T07:30Z', CHICAGO)).toBeNull()
    expect(parseWhen('2026-02-29', CHICAGO)).toBeNull()
    expect(parseWhen('2028-02-29', CHICAGO)).toBe('2028-02-29T06:00:00Z')
  })
})

describe('parseWhen — the day boundary is the zone’s', () => {
  test('the same bare clock time lands on different UTC days per zone', () => {
    // Chicago is still on the 6th, Tokyo is already on the 7th.
    expect(parseWhen('19:30', CHICAGO)).toBe('2026-09-07T00:30:00Z')
    expect(parseWhen('19:30', TOKYO)).toBe('2026-09-07T10:30:00Z')
  })

  test('so does yesterday', () => {
    expect(parseWhen('yesterday 12:00', CHICAGO)).toBe('2026-09-05T17:00:00Z')
    expect(parseWhen('yesterday 12:00', TOKYO)).toBe('2026-09-06T03:00:00Z')
  })

  test('am and pm resolve around noon and midnight', () => {
    expect(parseWhen('7pm', CHICAGO)).toBe('2026-09-07T00:00:00Z')
    expect(parseWhen('7:05am', CHICAGO)).toBe('2026-09-06T12:05:00Z')
    expect(parseWhen('12am', CHICAGO)).toBe('2026-09-06T05:00:00Z')
    expect(parseWhen('12pm', CHICAGO)).toBe('2026-09-06T17:00:00Z')
  })
})

describe('parseWhen — refusals', () => {
  test('text that is not a time is null', () => {
    expect(parseWhen('bench', CHICAGO)).toBeNull()
    expect(parseWhen('last tuesday', CHICAGO)).toBeNull()
    expect(parseWhen('-1 fortnight', CHICAGO)).toBeNull()
  })

  test('a bare number is too ambiguous to read as a clock', () => {
    expect(parseWhen('7', CHICAGO)).toBeNull()
  })

  test('a unit that names a property of every object is still not a unit', () => {
    expect(parseWhen('-1constructor', CHICAGO)).toBeNull()
    expect(parseWhen('+2tostring', CHICAGO)).toBeNull()
  })

  test('an impossible clock is null', () => {
    expect(parseWhen('25:00', CHICAGO)).toBeNull()
    expect(parseWhen('13pm', CHICAGO)).toBeNull()
  })
})

describe('formatZonedWhen', () => {
  test('renders the wall clock the zone shows', () => {
    expect(formatZonedWhen('2026-09-07T02:30:00Z', 'America/Chicago')).toBe('2026-09-06 21:30')
    expect(formatZonedWhen('2026-09-07T02:30:00Z', 'Asia/Tokyo')).toBe('2026-09-07 11:30')
  })

  test('round-trips through parseWhen', () => {
    const rendered = formatZonedWhen('2026-09-07T02:30:00Z', 'America/Chicago')

    expect(parseWhen(rendered, CHICAGO)).toBe('2026-09-07T02:30:00Z')
  })

  test('an unreadable instant renders as empty, never "Invalid Date"', () => {
    expect(formatZonedWhen('not a date', 'America/Chicago')).toBe('')
  })
})

describe('parseWhen — regressions', () => {
  test('a unit named after an Object.prototype member is null, not a thrown RangeError', () => {
    expect(parseWhen('-1constructor', CHICAGO)).toBeNull()
    expect(parseWhen('+2tostring', CHICAGO)).toBeNull()
    expect(parseWhen('-1hasownproperty', CHICAGO)).toBeNull()
  })

  test('today in the repeated fall-back hour is now, not the first 01:30', () => {
    // Chicago falls back at 02:00 CDT on 2026-11-01; 07:30Z is the second 01:30 (CST).
    const second = { timezone: 'America/Chicago', now: new Date('2026-11-01T07:30:00Z') }
    expect(parseWhen('now', second)).toBe('2026-11-01T07:30:00Z')
    expect(parseWhen('today', second)).toBe('2026-11-01T07:30:00Z')
    expect(parseWhen('-0d', second)).toBe('2026-11-01T07:30:00Z')
    // The first 01:30 (CDT) still reads as itself.
    const first = { timezone: 'America/Chicago', now: new Date('2026-11-01T06:30:00Z') }
    expect(parseWhen('today', first)).toBe('2026-11-01T06:30:00Z')
  })

  test('a day past the end of its month is refused rather than rolled into the next', () => {
    expect(parseWhen('2026-02-30', CHICAGO)).toBeNull()
    expect(parseWhen('2026-02-30T00:00Z', CHICAGO)).toBeNull()
    expect(parseWhen('2026-04-31 07:00', CHICAGO)).toBeNull()
    expect(parseWhen('2026-02-29', CHICAGO)).toBeNull()
    // Leap day and month ends still read.
    expect(parseWhen('2028-02-29', CHICAGO)).toBe('2028-02-29T06:00:00Z')
    expect(parseWhen('2026-04-30 07:00', CHICAGO)).toBe('2026-04-30T12:00:00Z')
  })

  test('formatZonedWhen keeps non-zero seconds, so the round trip is the same instant', () => {
    expect(formatZonedWhen('2026-09-07T02:30:37Z', 'America/Chicago')).toBe('2026-09-06 21:30:37')
    const rendered = formatZonedWhen('2026-09-07T02:30:37Z', 'America/Chicago')
    expect(parseWhen(rendered, CHICAGO)).toBe('2026-09-07T02:30:37Z')
  })
})

describe('parseWhen — times it cannot write', () => {
  test.each(['-999999999d', '+9999999d', '-9999999d', '-9999999999999h', '+99999999h'])(
    '%s reaches past the years 0100 to 9999: null',
    (text) => {
      expect(parseWhen(text, CHICAGO)).toBeNull()
    },
  )

  test('a year below 100 is null, not a year in the 1900s', () => {
    expect(parseWhen('0026-09-07', CHICAGO)).toBeNull()
    expect(parseWhen('0026-09-07T07:30Z', CHICAGO)).toBeNull()
  })

  test('a long offset inside the range still reads', () => {
    expect(parseWhen('-500000d', CHICAGO)).toMatch(/^0657-/)
  })
})

describe('parseWhen — daylight-saving changes', () => {
  test('a repeated wall clock is the first of the two, west and east of UTC', () => {
    expect(parseWhen('2026-11-01 01:30', CHICAGO)).toBe('2026-11-01T06:30:00Z')
    expect(parseWhen('2026-10-25 02:30', { timezone: 'Europe/Berlin' })).toBe(
      '2026-10-25T00:30:00Z',
    )
  })

  test('a skipped wall clock moves forward by the gap', () => {
    expect(parseWhen('2026-03-08 02:30', CHICAGO)).toBe('2026-03-08T08:30:00Z')
    expect(parseWhen('2026-03-29 02:30', { timezone: 'Europe/Berlin' })).toBe(
      '2026-03-29T01:30:00Z',
    )
  })

  test('so does a calendar step onto one', () => {
    // 02:30 in Chicago on the day before the change.
    const dayBefore = { timezone: 'America/Chicago', now: new Date('2026-03-07T08:30:00Z') }
    expect(parseWhen('tomorrow', dayBefore)).toBe('2026-03-08T08:30:00Z')
  })
})
