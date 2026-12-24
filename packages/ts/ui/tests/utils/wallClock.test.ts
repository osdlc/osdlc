/** `fromZoned` where a wall clock names no instant or two of them. */
import { describe, expect, test } from 'vitest'

import { fromZoned, zonedParts, type WallClock } from '../../app/utils/zoned/wallClock'

function read(text: string, zone: string): string {
  const [year, month, day, hour, minute] = text.split(/\D/).map(Number) as number[]
  const wall = { year, month, day, hour, minute, second: 0 } as WallClock
  return fromZoned(wall, zone).toISOString().slice(0, 16)
}

describe('fromZoned', () => {
  test.each([
    ['2026-11-01 01:30', 'America/Chicago', '2026-11-01T06:30'],
    ['2026-10-25 02:30', 'Europe/Berlin', '2026-10-25T00:30'],
    ['2026-04-05 01:45', 'Australia/Lord_Howe', '2026-04-04T14:45'],
  ])('%s shows twice in %s: the first one', (wall, zone, utc) => {
    expect(read(wall, zone)).toBe(utc)
  })

  test.each([
    ['2026-03-08 02:30', 'America/Chicago', '2026-03-08T08:30'],
    ['2026-03-29 02:30', 'Europe/Berlin', '2026-03-29T01:30'],
    // Half an hour is skipped: 02:15 is 02:45.
    ['2026-10-04 02:15', 'Australia/Lord_Howe', '2026-10-03T15:45'],
    // A whole day is skipped at the date line: noon on the 30th is noon on the 31st.
    ['2011-12-30 12:00', 'Pacific/Apia', '2011-12-30T22:00'],
  ])('%s never shows in %s: forward by the gap', (wall, zone, utc) => {
    expect(read(wall, zone)).toBe(utc)
  })

  test('each hour of the days around a change reads back to its own wall clock', () => {
    for (const zone of ['America/Chicago', 'Europe/Berlin', 'Australia/Lord_Howe', 'Pacific/Apia'])
      for (const day of ['2011-12-29', '2026-03-07', '2026-03-28', '2026-04-04', '2026-10-03'])
        for (let i = 0; i < 96; i++) {
          const instant = new Date(Date.parse(`${day}T00:00Z`) + i * 1_800_000)
          const wall = zonedParts(instant, zone)
          const back = fromZoned(wall, zone)
          expect(zonedParts(back, zone), `${zone} ${instant.toISOString()}`).toEqual(wall)
          expect(back.getTime()).toBeLessThanOrEqual(instant.getTime())
        }
  })

  test('a year below 100 is that year, not one in the 1900s', () => {
    expect(read('0026-09-07 12:00', 'UTC')).toBe('0026-09-07T12:00')
  })
})
