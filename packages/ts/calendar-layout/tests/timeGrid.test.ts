import { describe, expect, test } from 'vitest'

import { type DayGrid, gridHeight, hourRows, layoutDay, nowLine, splitByDay } from '../src/index.ts'
import {
  at,
  AUTUMN,
  DAY,
  HOUR,
  iso,
  type NamedEvent,
  place,
  seededRandom,
  SPRING,
  timed,
  ZONE,
} from './helpers.ts'

const WHOLE_DAY = { hours: { from: 0, to: 24 } }

/** `name: [lane, lanes]` of each event drawn. */
const lanes = (layout: ReturnType<typeof place>) =>
  Object.fromEntries(layout.events.map((p) => [p.event.name, [p.lane, p.lanes]]))

const boxOf = (layout: ReturnType<typeof place>, name: string) =>
  layout.events.find((p) => p.event.name === name)

describe('lanes', () => {
  type Case = [string, [string, number, number][], Record<string, [number, number]>]
  test.each<Case>([
    [
      'apart',
      [
        ['a', 9, 10],
        ['b', 11, 12],
      ],
      { a: [0, 1], b: [0, 1] },
    ],
    [
      'back to back',
      [
        ['a', 9, 10],
        ['b', 10, 11],
      ],
      { a: [0, 1], b: [0, 1] },
    ],
    [
      'two overlap',
      [
        ['a', 9, 11],
        ['b', 10, 12],
      ],
      { a: [0, 2], b: [1, 2] },
    ],
    [
      'three overlap',
      [
        ['a', 9, 12],
        ['b', 9.5, 11],
        ['c', 10, 11.5],
      ],
      { a: [0, 3], b: [1, 3], c: [2, 3] },
    ],
    [
      'nested',
      [
        ['outer', 9, 13],
        ['inner', 10, 11],
      ],
      { outer: [0, 2], inner: [1, 2] },
    ],
    [
      'a chain reuses a lane',
      [
        ['a', 9, 10.5],
        ['b', 10, 11.5],
        ['c', 11, 12],
      ],
      { a: [0, 2], b: [1, 2], c: [0, 2] },
    ],
    [
      'the longer goes first',
      [
        ['short', 9, 10],
        ['long', 9, 12],
      ],
      { long: [0, 2], short: [1, 2] },
    ],
  ])('%s', (_, input, expected) => {
    expect(lanes(place(input.map(([name, from, to]) => timed(name, at(from), at(to)))))).toEqual(
      expected,
    )
  })
})

describe('boxes', () => {
  test('an event is placed by its time', () => {
    expect(place([timed('a', at(9), at(10.5))])).toEqual({
      events: [
        {
          event: timed('a', at(9), at(10.5)),
          top: 120,
          height: 90,
          lane: 0,
          lanes: 1,
          clippedTop: false,
          clippedBottom: false,
        },
      ],
      folds: [],
    })
  })

  test('a moment gets the least height, and overlaps what starts within it', () => {
    const moment = timed('moment', at(9), at(9))
    const after = place([moment, timed('later', at(9.5), at(10))])
    expect(boxOf(after, 'moment')).toMatchObject({ top: 120, height: 18, lanes: 1 })
    expect(lanes(place([moment, timed('soon', at(9.25), at(10))])).moment).toEqual([0, 2])
    expect(place([moment], {}, { minHeightPx: 24 }).events[0]?.height).toBe(24)
  })

  test('an event is cut to the hours that show, and left out when it is outside them', () => {
    const layout = place([
      timed('early', at(5), at(8)),
      timed('late', at(20), at(23)),
      timed('before', at(2), at(7)),
      timed('after', at(21), at(23)),
      timed('moment before', at(6), at(6)),
    ])
    expect(layout.events).toMatchObject([
      { event: { name: 'early' }, top: 0, height: 60, clippedTop: true, clippedBottom: false },
      { event: { name: 'late' }, top: 780, height: 60, clippedTop: false, clippedBottom: true },
    ])
  })

  test('an event too near the bottom for the least height moves up', () => {
    const [box] = place([timed('a', at(20.95), at(21))]).events
    expect(box?.height).toBeCloseTo(18)
    expect((box?.top ?? 0) + (box?.height ?? 0)).toBeCloseTo(840)
  })

  test('hours that are none, or the wrong way round, draw nothing', () => {
    const event = timed('a', at(6), at(12))
    for (const hours of [
      { from: 9, to: 9 },
      { from: 12, to: 8 },
    ]) {
      expect(place([event], { hours })).toEqual({ events: [], folds: [] })
      expect(hourRows({ day: DAY, timeZone: ZONE, hourPx: 60, hours })).toEqual([])
    }
  })
})

describe('folding', () => {
  const four = ['a', 'b', 'c', 'd'].map((name, i) => timed(name, at(9 + i / 4), at(11)))

  test('events past the last lane fold into it, with the one they overlap there', () => {
    const { events, folds } = place(four, {}, { maxLanes: 2 })
    expect(events.map((p) => [p.event.name, p.lane, p.lanes])).toEqual([['a', 0, 2]])
    // The box at b's top is 18 px tall: c starts 15 px down, within it, and d after it.
    expect(folds.map((fold) => fold.events.map((e) => e.name))).toEqual([['b', 'c'], ['d']])
    expect(folds[0]).toMatchObject({ top: 135, height: 18, lane: 1, lanes: 2 })
  })

  test('nothing folds when the lanes suffice', () => {
    expect(place(four, {}, { maxLanes: 4 })).toEqual(place(four))
  })

  test('an event of the last lane that is clear of the folded ones is still drawn', () => {
    const { events, folds } = place(
      [
        timed('long', at(9), at(14)),
        timed('b', at(9), at(10)),
        timed('c', at(9), at(9.5)),
        timed('clear', at(12), at(13)),
      ],
      {},
      { maxLanes: 2 },
    )
    expect(events.map((p) => p.event.name)).toEqual(['long', 'clear'])
    expect(folds.map((fold) => fold.events.map((e) => e.name))).toEqual([['b', 'c']])
  })

  test('one lane is the least', () => {
    const { events, folds } = place(four, {}, { maxLanes: 0 })
    expect(events).toEqual([])
    expect(folds.flatMap((fold) => fold.events)).toHaveLength(4)
  })
})

test('no two boxes cover each other, and no event is lost', () => {
  const random = seededRandom(7)
  for (let round = 0; round < 300; round += 1) {
    const day = [DAY, SPRING, AUTUMN][round % 3] as string
    const events = Array.from({ length: 1 + Math.floor(random() * 14) }, (_, i) => {
      const start = at(0, day) + Math.floor(random() * 22 * 12) * 300_000
      return timed(`e${i}`, start, start + Math.floor(random() * 36) * 300_000)
    })
    const maxLanes = [undefined, 1, 2, 3][round % 4]
    const scale = round % 2 ? ('clock' as const) : ('elapsed' as const)
    const grid = { ...WHOLE_DAY, day, scale }
    const { events: drawn, folds } = place(events, grid, { maxLanes, minHeightPx: 24 })

    const names = [...drawn.map((p) => p.event), ...folds.flatMap((fold) => fold.events)]
    expect(names.map((e: NamedEvent) => e.name).sort()).toEqual(events.map((e) => e.name).sort())

    const height = gridHeight({ timeZone: ZONE, hourPx: 60, ...grid })
    const boxes = [...drawn, ...folds]
    for (const a of boxes) {
      expect(a.top).toBeGreaterThanOrEqual(0)
      expect(a.top + a.height).toBeLessThanOrEqual(height + 1e-6)
      expect(a.lanes).toBeLessThanOrEqual(maxLanes ?? Infinity)
      for (const b of boxes) {
        if (a === b) continue
        const beside =
          (a.lane + 1) / a.lanes <= b.lane / b.lanes + 1e-9 ||
          (b.lane + 1) / b.lanes <= a.lane / a.lanes + 1e-9
        const apart = a.top + a.height <= b.top + 1e-6 || b.top + b.height <= a.top + 1e-6
        expect(beside || apart).toBe(true)
      }
    }
  }
})

describe('a day that changes the clocks', () => {
  const grid = (day: string, scale?: DayGrid['scale']): DayGrid => ({
    day,
    timeZone: ZONE,
    hourPx: 60,
    scale,
  })
  const hours = (day: string, scale?: DayGrid['scale']) =>
    hourRows(grid(day, scale)).map((row) => row.hour)

  test('elapsed: a row for each hour that passes', () => {
    expect(hours(SPRING).slice(0, 4)).toEqual([0, 1, 3, 4])
    expect(gridHeight(grid(SPRING))).toBe(23 * 60)
    expect(hours(AUTUMN).slice(0, 4)).toEqual([0, 1, 1, 2])
    expect(gridHeight(grid(AUTUMN))).toBe(25 * 60)
  })

  test('elapsed: an event is as tall as it is long', () => {
    const spring = place([timed('a', at(3, SPRING), at(4, SPRING))], { ...WHOLE_DAY, day: SPRING })
    expect(spring.events).toMatchObject([{ top: 120, height: 60 }])
    const autumn = place([timed('a', at(1, AUTUMN), at(2, AUTUMN))], { ...WHOLE_DAY, day: AUTUMN })
    expect(autumn.events).toMatchObject([{ top: 60, height: 120 }])
    expect(nowLine(at(4, SPRING), grid(SPRING))).toBe(180)
  })

  test('elapsed: a change of half an hour shows in the minutes', () => {
    const rows = hourRows({ day: '2026-10-04', timeZone: 'Australia/Lord_Howe', hourPx: 60 })
    expect(rows.slice(1, 4).map((row) => [row.hour, row.minute])).toEqual([
      [1, 0],
      [2, 30],
      [3, 30],
    ])
    expect(gridHeight({ day: '2026-10-04', timeZone: 'Australia/Lord_Howe', hourPx: 60 })).toBe(
      23.5 * 60,
    )
  })

  test('clock: every day has the same rows, and events sit at what the clock reads', () => {
    for (const day of [SPRING, AUTUMN]) {
      expect(hours(day, 'clock')).toEqual(Array.from({ length: 24 }, (_, i) => i))
      expect(gridHeight(grid(day, 'clock'))).toBe(24 * 60)
      const layout = place([timed('a', at(9, day), at(10, day))], {
        ...WHOLE_DAY,
        day,
        scale: 'clock',
      })
      expect(layout.events, day).toMatchObject([{ top: 540, height: 60 }])
      expect(nowLine(at(9, day), grid(day, 'clock'))).toBe(540)
    }
  })

  // The clocks of ZONE go back from 02:00 to 01:00; hours count from the first midnight.
  const clockAutumn = { ...WHOLE_DAY, day: AUTUMN, scale: 'clock' as const }
  const passed = (from: number, to: number, name = 'a') =>
    timed(name, at(0, AUTUMN) + from * HOUR, at(0, AUTUMN) + to * HOUR)

  test.each([
    ['01:00 to the second 01:00', 1, 2, 60, 60],
    ['01:00 to the second 01:15', 1, 2.25, 60, 60],
    ['01:30 to the second 01:15', 1.5, 2.25, 60, 60],
    ['00:30 to the second 01:15', 0.5, 2.25, 30, 90],
    ['01:30 to 03:00', 1.5, 4, 60, 120],
    ['01:30 to the turn', 1.5, 2, 90, 30],
    ['the second 01:00 to 01:30', 2, 2.5, 60, 30],
    ['before the turn', 0.5, 1.5, 30, 60],
  ])('clock: %s covers what the clock reads', (_, from, to, top, height) => {
    expect(place([passed(from, to)], clockAutumn).events).toMatchObject([{ top, height }])
  })

  test('clock: events that overlap while the clocks go back get lanes', () => {
    const layout = place([passed(1.5, 2 + 2 / 3), passed(1.75, 1 + 11 / 12, 'b')], clockAutumn)
    expect(lanes(layout)).toEqual({ a: [0, 2], b: [1, 2] })
  })

  test('clock: an event over by the first hour that shows is left out', () => {
    const grid = { ...clockAutumn, hours: { from: 2, to: 5 } }
    expect(place([passed(1.5, 2.25)], grid).events).toEqual([])
  })

  test('clock: a skipped hour has the instant of the row after it', () => {
    const rows = hourRows(grid(SPRING, 'clock'))
    expect(rows.slice(1, 5).map((row) => row.instant)).toEqual(
      [1, 3, 3, 4].map((hour) => at(hour, SPRING)),
    )
    expect(new Set(rows.map((row) => row.top)).size).toBe(24)
  })

  test('clock: an event to midnight reaches the bottom', () => {
    const layout = place([timed('a', at(22), at(3, '2026-11-23'))], {
      ...WHOLE_DAY,
      scale: 'clock',
    })
    expect(layout.events).toMatchObject([{ top: 1320, height: 120, clippedBottom: true }])
  })
})

describe('fitting a height', () => {
  test.each([DAY, SPRING, AUTUMN])('the grid of %s fills it, with either scale', (day) => {
    for (const scale of ['elapsed', 'clock'] as const) {
      for (const hours of [undefined, { from: 1, to: 9 }]) {
        const grid = { day, timeZone: ZONE, scale, hours }
        const hourPx = 480 / gridHeight({ ...grid, hourPx: 1 })
        expect(gridHeight({ ...grid, hourPx })).toBeCloseTo(480)
      }
    }
  })
})

describe('hours and now', () => {
  const grid: DayGrid = { day: DAY, timeZone: ZONE, hourPx: 60, hours: { from: 7, to: 21 } }

  test('rows start at the first hour that shows', () => {
    const rows = hourRows(grid)
    expect(rows).toHaveLength(14)
    expect(rows[0]).toEqual({ instant: at(7), hour: 7, minute: 0, top: 0 })
    expect(rows.at(-1)).toEqual({ instant: at(20), hour: 20, minute: 0, top: 780 })
    expect(gridHeight(grid)).toBe(840)
  })

  test('hours past the day are cut to it', () => {
    expect(gridHeight({ ...grid, hours: { from: -3, to: 30 } })).toBe(24 * 60)
  })

  test('the now line shows only on its day and within the hours', () => {
    expect(nowLine(at(9.5), grid)).toBe(150)
    expect(nowLine(at(7), grid)).toBe(0)
    expect(nowLine(at(6.9), grid)).toBeNull()
    expect(nowLine(at(21), grid)).toBeNull()
    for (const scale of ['elapsed', 'clock'] as const)
      expect(nowLine(at(9, '2026-11-23'), { ...grid, scale }), scale).toBeNull()
  })

  test('events come back as they were given', () => {
    const event = { start: iso(at(9)), end: iso(at(10)), color: 'teal' }
    const [slice] = splitByDay([event], [DAY], ZONE)
    expect(layoutDay(slice?.segments ?? [], grid).events[0]?.event).toBe(event)
  })
})

test.each(['elapsed', 'clock'] as const)('a day before 1970 is like any other: %s', (scale) => {
  const day = '1969-07-20'
  const grid: DayGrid = { day, timeZone: ZONE, hourPx: 60, scale }
  expect(hourRows(grid).map((row) => [row.hour, row.minute])).toEqual(
    Array.from({ length: 24 }, (_, hour) => [hour, 0]),
  )
  expect(nowLine(at(9, day), grid)).toBe(540)
  const layout = place([timed('a', at(9, day), at(10, day))], { ...WHOLE_DAY, day, scale })
  expect(layout.events).toMatchObject([{ top: 540, height: 60 }])
})
