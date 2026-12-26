import { describe, expect, test } from 'vitest'

import {
  dayBounds,
  daysFrom,
  eventDays,
  eventsByDay,
  isBanner,
  layoutBars,
  splitByDay,
} from '../src/index.ts'
import { allDay, at, DAY, SPRING, timed, ZONE } from './helpers.ts'

const NEXT = '2026-11-23'

describe('eventDays', () => {
  test('all-day days are the same in every zone, and the end is not included', () => {
    const event = allDay('conference', DAY, '2026-11-24')
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles', 'UTC'])
      expect(eventDays(event, zone), zone).toEqual({ first: DAY, last: NEXT })
  })

  test('an all-day event that ends where it starts is one day', () => {
    expect(eventDays(allDay('a', DAY, DAY), ZONE)).toEqual({ first: DAY, last: DAY })
  })

  test('all-day instants are read in the zone', () => {
    const event = { ...timed('a', at(0), at(0, NEXT)), allDay: true }
    expect(eventDays(event, ZONE)).toEqual({ first: DAY, last: DAY })
  })

  test('an event that ends at midnight does not touch the next day', () => {
    expect(eventDays(timed('a', at(22), at(0, NEXT)), ZONE)).toEqual({ first: DAY, last: DAY })
  })

  test('an end before the start counts as the start', () => {
    expect(eventDays(timed('a', at(9), at(9, '2026-11-20')), ZONE)).toEqual({
      first: DAY,
      last: DAY,
    })
  })
})

describe('splitByDay', () => {
  test('an event over midnight is cut there', () => {
    const [first, second] = splitByDay([timed('late', at(22), at(2, NEXT))], [DAY, NEXT], ZONE)
    expect(first?.segments).toMatchObject([
      { end: dayBounds(DAY, ZONE).end, startsBefore: false, endsAfter: true },
    ])
    expect(second?.segments).toMatchObject([
      { start: dayBounds(NEXT, ZONE).start, startsBefore: true, endsAfter: false },
    ])
  })

  test('a moment at midnight belongs to the day it opens', () => {
    const midnight = at(0, NEXT)
    const slices = splitByDay([timed('now', midnight, midnight)], [DAY, NEXT], ZONE)
    expect(slices.map((slice) => slice.segments.length)).toEqual([0, 1])
  })

  test('an event of 24 hours or more is a banner on each day it touches', () => {
    const trip = timed('trip', at(15), at(15, '2026-11-24'))
    const slices = splitByDay([trip], daysFrom('2026-11-21', 5), ZONE)
    expect(slices.map((slice) => slice.banners.length)).toEqual([0, 1, 1, 1, 0])
    expect(slices.every((slice) => slice.segments.length === 0)).toBe(true)
    expect(isBanner(trip)).toBe(true)
    expect(isBanner(timed('long', at(0), at(23)))).toBe(false)
  })

  test('an all-day event keeps its date on a day that changes the clocks', () => {
    const days = daysFrom('2026-03-07', 3)
    for (const zone of [ZONE, 'Asia/Tokyo', 'Pacific/Honolulu']) {
      const slices = splitByDay([allDay('a', SPRING, '2026-03-09')], days, zone)
      expect(
        slices.map((slice) => slice.banners.length),
        zone,
      ).toEqual([0, 1, 0])
    }
  })

  test('an event with a start or end that cannot be read is left out', () => {
    const bad = [
      { name: 'no start', start: 'soon', end: '2026-11-22T17:00:00Z' },
      { name: 'no end', start: '2026-11-22T16:00:00Z', end: '' },
      allDay('no such day', '2026-02-30', '2026-03-03'),
      allDay('words', 'today', 'tomorrow'),
    ]
    const days = [DAY, '2026-03-02']
    for (const slice of splitByDay(bad, days, ZONE))
      expect(slice).toMatchObject({ banners: [], segments: [] })
    expect([...eventsByDay(bad, days, ZONE).values()]).toEqual([[], []])
  })
})

test('eventsByDay lists an event under every day it touches', () => {
  const trip = allDay('trip', '2026-11-10', '2026-11-13')
  const call = timed('call', at(9, '2026-11-11'), at(10, '2026-11-11'))
  const other = allDay('other', '2027-02-01', '2027-02-02')
  const byDay = eventsByDay([trip, call, other], daysFrom('2026-11-09', 5), ZONE)
  expect([...byDay.values()]).toEqual([[], [trip], [trip, call], [trip], []])
})

test('a day the calendar does not have is refused', () => {
  const days = ['2026-02-28', '2026-02-30']
  expect(() => eventsByDay([], days, ZONE)).toThrow(RangeError)
  expect(() => splitByDay([], days, ZONE)).toThrow(RangeError)
})

test('an unknown zone is refused only where an event needs it', () => {
  const zone = 'Mars/Olympus'
  const conference = allDay('conference', DAY, NEXT)
  const call = timed('call', at(9), at(10))
  expect(eventDays(conference, zone)).toEqual({ first: DAY, last: DAY })
  expect(eventsByDay([conference], [DAY], zone).get(DAY)).toEqual([conference])
  expect(layoutBars([conference], [DAY], zone).bars).toHaveLength(1)
  expect(() => eventDays(call, zone)).toThrow(RangeError)
  expect(() => eventsByDay([call], [DAY], zone)).toThrow(RangeError)
  expect(() => layoutBars([call], [DAY], zone)).toThrow(RangeError)
})
