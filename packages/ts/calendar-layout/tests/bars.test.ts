import { describe, expect, test } from 'vitest'

import { addDays, daysFrom, layoutBars } from '../src/index.ts'
import { allDay, at, DAY, type NamedEvent, seededRandom, timed, ZONE } from './helpers.ts'

/** Sunday 22 to Saturday 28 November. */
const WEEK = daysFrom(DAY, 7)
const TUESDAY = '2026-11-24'

const row = (events: readonly NamedEvent[], maxLanes?: number, days = WEEK) =>
  layoutBars(events, days, ZONE, { maxLanes })
const barOf = (layout: ReturnType<typeof row>, name: string) =>
  layout.bars.find((bar) => bar.event.name === name)

describe('layoutBars', () => {
  test('an event of several days is one bar, above the single ones', () => {
    const layout = row([
      timed('call', at(9, TUESDAY), at(10, TUESDAY)),
      allDay('trip', '2026-11-23', '2026-11-26'),
    ])
    expect(barOf(layout, 'trip')).toMatchObject({ column: 1, span: 3, lane: 0 })
    expect(barOf(layout, 'call')).toMatchObject({ column: 2, span: 1, lane: 1 })
    expect(layout.lanes).toBe(2)
  })

  test('a bar is cut at the ends of the row', () => {
    const layout = row([
      allDay('before', '2026-11-19', '2026-11-25'),
      allDay('after', '2026-11-27', '2026-12-03'),
      allDay('outside', '2026-11-01', DAY),
    ])
    expect(layout.bars).toMatchObject([
      { column: 0, span: 3, startsBefore: true, endsAfter: false },
      { column: 5, span: 2, startsBefore: false, endsAfter: true },
    ])
  })

  test('bars that touch share a lane, bars that overlap do not', () => {
    const layout = row([
      allDay('a', '2026-11-23', '2026-11-26'),
      allDay('b', '2026-11-25', '2026-11-27'),
      allDay('c', '2026-11-26', '2026-11-28'),
    ])
    expect(['a', 'b', 'c'].map((name) => barOf(layout, name)?.lane)).toEqual([0, 1, 0])
  })

  test.each([
    ['they fit', 3, 3, 0],
    ['one too many', 4, 3, 2],
    ['many too many', 10, 3, 8],
    ['one line is only the count', 2, 1, 2],
    ['no lines', 2, 0, 2],
  ])('%s: %i events in %i lines hide %i', (_, count, maxLanes, hidden) => {
    const events = Array.from({ length: count }, (_, i) =>
      timed(`e${i}`, at(8 + i, TUESDAY), at(9 + i, TUESDAY)),
    )
    const layout = row(events, maxLanes)
    expect(layout.hidden).toEqual([0, 0, hidden, 0, 0, 0, 0])
    expect(layout.bars.map((bar) => bar.event.name)).toEqual(
      events.slice(0, count - hidden).map((event) => event.name),
    )
  })

  test('a hidden bar counts on each day it covers', () => {
    const events = ['a', 'b', 'c'].map((name) => allDay(name, DAY, '2026-11-25'))
    const layout = row(events, 2)
    expect(layout.bars).toHaveLength(1)
    expect(layout.lanes).toBe(1)
    expect(layout.hidden).toEqual([2, 2, 2, 0, 0, 0, 0])
  })

  test('a day the calendar does not have is refused, with or without events', () => {
    expect(() => row([], undefined, ['2026-02-28', '2026-02-30'])).toThrow(RangeError)
  })

  test('no days and no events are empty', () => {
    expect(row([allDay('a', DAY, DAY)], undefined, [])).toEqual({ bars: [], lanes: 0, hidden: [] })
    expect(row([])).toEqual({ bars: [], lanes: 0, hidden: [0, 0, 0, 0, 0, 0, 0] })
  })

  test('bars never collide, and "+N more" always has its line', () => {
    const random = seededRandom(11)
    for (let round = 0; round < 300; round += 1) {
      const events = Array.from({ length: Math.floor(random() * 12) }, (_, i) => {
        const start = addDays(DAY, Math.floor(random() * 11) - 3)
        return allDay(`e${i}`, start, addDays(start, 1 + Math.floor(random() * 5)))
      })
      const maxLanes = 1 + (round % 4)
      const { bars, hidden } = row(events, maxLanes)
      WEEK.forEach((day, i) => {
        const used = bars
          .filter((bar) => bar.column <= i && i < bar.column + bar.span)
          .map((bar) => bar.lane)
        expect(new Set(used).size).toBe(used.length)
        const lines = maxLanes - (hidden[i] ? 1 : 0)
        expect(used.every((lane) => lane < lines)).toBe(true)
        const onDay = events.filter((event) => event.start <= day && day < event.end)
        expect(used.length + (hidden[i] ?? 0)).toBe(onDay.length)
      })
    }
  })
})
