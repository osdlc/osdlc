import { describe, expect, test } from 'vitest'

import { assertZone, instantsOf, naiveOf, offsetOf } from '../src/zone.ts'

const NY = 'America/New_York'
const at = (iso: string): number => Date.parse(iso)

describe('assertZone', () => {
  test('accepts a known zone and the machine zone, and refuses any other name', () => {
    expect(() => assertZone(NY)).not.toThrow()
    expect(() => assertZone(undefined)).not.toThrow()
    expect(() => assertZone('Mars/Olympus')).toThrow(RangeError)
  })
})

describe('naiveOf and offsetOf', () => {
  test('read the clock of the zone', () => {
    expect(naiveOf(at('2026-07-01T12:00:00Z'), NY)).toBe(at('2026-07-01T08:00:00Z'))
    expect(offsetOf(at('2026-07-01T12:00:00Z'), NY)).toBe(-4 * 3_600_000)
    expect(offsetOf(at('2026-01-01T12:00:00Z'), NY)).toBe(-5 * 3_600_000)
  })

  test('midnight reads as hour 0 of the new day', () => {
    expect(naiveOf(at('2026-07-01T04:00:00Z'), NY)).toBe(at('2026-07-01T00:00:00Z'))
  })
})

describe('instantsOf', () => {
  test('one instant for an ordinary reading', () => {
    expect(instantsOf(at('2026-07-01T08:00:00Z'), NY)).toEqual([at('2026-07-01T12:00:00Z')])
  })

  test('both instants of a repeated reading, first one first', () => {
    expect(instantsOf(at('2026-11-01T01:30:00Z'), NY)).toEqual([
      at('2026-11-01T05:30:00Z'),
      at('2026-11-01T06:30:00Z'),
    ])
  })

  test('the first valid minute for a skipped reading', () => {
    expect(instantsOf(at('2026-03-08T02:30:00Z'), NY)).toEqual([at('2026-03-08T07:00:00Z')])
  })

  test('a half-hour change, as on Lord Howe Island', () => {
    const zone = 'Australia/Lord_Howe'
    expect(instantsOf(at('2026-10-04T02:15:00Z'), zone)).toEqual([at('2026-10-03T15:30:00Z')])
  })

  test('a whole skipped day, as in Samoa in 2011', () => {
    expect(instantsOf(at('2011-12-30T12:00:00Z'), 'Pacific/Apia')).toEqual([
      at('2011-12-30T10:00:00Z'),
    ])
  })
})
