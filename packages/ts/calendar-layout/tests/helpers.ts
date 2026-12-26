import { type CalendarEvent, type DayGrid, instantAt, layoutDay, splitByDay } from '../src/index.ts'
import type { DayLayoutOptions } from '../src/index.ts'

export const ZONE = 'America/Chicago'
/** A Sunday with no clock change in `ZONE`. */
export const DAY = '2026-11-22'
/** The clocks of `ZONE` skip 02:00 to 03:00. */
export const SPRING = '2026-03-08'
/** The clocks of `ZONE` read 01:00 to 02:00 twice. */
export const AUTUMN = '2026-11-01'
export const HOUR = 3_600_000

export interface NamedEvent extends CalendarEvent {
  name: string
}

export const iso = (instant: number): string => new Date(instant).toISOString()

/** The instant of a clock time in hours, such as 9.5 for 09:30. */
export const at = (hour: number, day = DAY, zone = ZONE): number => instantAt(day, hour * 60, zone)

export const timed = (name: string, start: number, end: number): NamedEvent => ({
  name,
  start: iso(start),
  end: iso(end),
})

export const allDay = (name: string, start: string, end: string): NamedEvent => ({
  name,
  start,
  end,
  allDay: true,
})

/** Splits and places events on one day, 60 px an hour from 7 to 21 unless `grid` says otherwise. */
export function place(
  events: readonly NamedEvent[],
  grid: Partial<DayGrid> = {},
  options: DayLayoutOptions = {},
) {
  const full = { day: DAY, timeZone: ZONE, hours: { from: 7, to: 21 }, hourPx: 60, ...grid }
  const [slice] = splitByDay(events, [full.day], full.timeZone)
  return layoutDay(slice?.segments ?? [], full, options)
}

/** Random numbers that are the same in every run (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
