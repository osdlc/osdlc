/** The README's examples, run through the package's name. */

import { describe, expect, test } from 'vitest'

import {
  dayAt,
  dayBounds,
  type DayGrid,
  eventDays,
  isBanner,
  layoutBars,
  layoutDay,
  localeWeekStart,
  monthGrid,
  shiftAnchor,
  splitByDay,
  viewDays,
  viewHolds,
} from '@osdlc/calendar-layout'

const timeZone = 'America/Chicago'
const events = [
  { title: 'Stand-up', start: '2026-11-23T15:00:00Z', end: '2026-11-23T15:30:00Z' },
  { title: 'Review', start: '2026-11-23T15:15:00Z', end: '2026-11-23T16:00:00Z' },
  { title: 'Conference', start: '2026-11-23', end: '2026-11-25', allDay: true },
]

describe('README', () => {
  test('quick start: a day with two events that overlap', () => {
    for (const { day, banners, segments } of splitByDay(events, ['2026-11-23'], timeZone)) {
      const grid: DayGrid = { day, timeZone, hourPx: 48, hours: { from: 7, to: 21 } }
      const { events: placed } = layoutDay(segments, grid)

      expect(banners.map((event) => event.title)).toEqual(['Conference'])
      expect(placed.map((p) => [p.event.title, p.top, p.height, p.lane, p.lanes])).toEqual([
        ['Stand-up', 96, 24, 0, 2],
        ['Review', 108, 36, 1, 2],
      ])
    }
  })

  test('a month with "+N more"', () => {
    const days = monthGrid('2026-11-23')[4]?.map((d) => d.day) ?? []
    const { bars, hidden } = layoutBars(events, days, timeZone, { maxLanes: 2 })
    expect(bars).toMatchObject([
      { event: { title: 'Conference' }, column: 0, span: 2, lane: 0, endsAfter: false },
    ])
    expect(hidden).toEqual([2, 0, 0, 0, 0, 0, 0])
  })

  test('the all-day row of a week', () => {
    const days = viewDays('week', '2026-11-23')
    expect(layoutBars(events.filter(isBanner), days, timeZone).lanes).toBe(1)
  })

  test('the days of one event', () => {
    const conference = { start: '2026-11-23', end: '2026-11-25', allDay: true }
    expect(eventDays(conference, timeZone)).toEqual({ first: '2026-11-23', last: '2026-11-24' })
  })

  test('paging', () => {
    const options = { weekStartsOn: localeWeekStart('en-US') }
    const today = dayAt(Date.parse('2026-11-24T04:00:00Z'), timeZone)
    expect(today).toBe('2026-11-23')

    const next = shiftAnchor('week', today, 1, options)
    const days = viewDays('week', next, options)
    expect([days[0], days.at(-1)]).toEqual(['2026-11-29', '2026-12-05'])
    expect(viewHolds('week', next, today, options)).toBe(false)
    expect(dayBounds('2026-11-29', timeZone).start).toBe(Date.parse('2026-11-29T06:00:00Z'))
  })

  test('a title from Intl', () => {
    const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
    const title = format.formatRange(new Date('2026-11-22'), new Date('2026-11-28'))
    expect(title.replace(/\s/g, ' ')).toBe('Nov 22 – 28, 2026')
  })
})
