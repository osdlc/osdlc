/** Between instants (milliseconds since the epoch) and the clock of an IANA time zone. */
import { addDays, daysBetween } from './days.ts'

export const HOUR_MS = 3_600_000
export const DAY_HOURS = 24
const DAY_MS = DAY_HOURS * HOUR_MS
const MINUTE_MS = 60_000

const formatters = new Map<string, Intl.DateTimeFormat>()

/** What the clock of `timeZone` reads at `instant`, as the UTC time that reads the same. */
function wallAsUtc(instant: number, timeZone: string): number {
  let format = formatters.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, format)
  }
  const read: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {}
  for (const part of format.formatToParts(instant)) read[part.type] = Number(part.value)
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = read
  const millisecond = instant - Math.floor(instant / 1000) * 1000
  return Date.UTC(year, month - 1, day, hour, minute, second, millisecond)
}

/**
 * The day it is in `timeZone` at `instant`.
 *
 * @experimental
 */
export const dayAt = (instant: number, timeZone: string): string =>
  new Date(wallAsUtc(instant, timeZone)).toISOString().slice(0, 10)

/** Milliseconds since midnight on the clock of `timeZone` at `instant`. */
export const clockMs = (instant: number, timeZone: string): number =>
  // `%` keeps the sign, and an instant before 1970 is negative.
  ((wallAsUtc(instant, timeZone) % DAY_MS) + DAY_MS) % DAY_MS

/**
 * The instant at which the clock of `timeZone` reads `minutes` after midnight on `day`. A time that
 * a clock change skips lands as far after the change as it was meant to be: 02:30 becomes 03:30. A
 * time that a clock change repeats is the first of the two.
 *
 * @experimental
 */
export function instantAt(day: string, minutes: number, timeZone: string): number {
  const wall = daysBetween('1970-01-01', day) * DAY_MS + minutes * MINUTE_MS
  const offsetNear = (utc: number) => wallAsUtc(utc, timeZone) - utc
  const before = wall - offsetNear(wall - DAY_MS)
  const after = wall - offsetNear(wall + DAY_MS)
  const matches = [before, after].filter((t) => wallAsUtc(t, timeZone) === wall)
  return matches.length > 0 ? Math.min(...matches) : before
}

/**
 * A span of time in milliseconds since the epoch; `end` is the first instant after it.
 *
 * @experimental
 */
export interface InstantRange {
  start: number
  end: number
}

/**
 * The span of `day` in `timeZone`: 23 or 25 hours long on most days that change the clocks.
 *
 * @experimental
 */
export const dayBounds = (day: string, timeZone: string): InstantRange => ({
  start: instantAt(day, 0, timeZone),
  end: instantAt(addDays(day, 1), 0, timeZone),
})

/** The moment the clocks go back during a day. */
export interface TurnBack {
  instant: number
  /** What the clock had reached, in milliseconds since midnight: 02:00 where 01:00 is repeated. */
  from: number
  /** What it reads from then on. */
  to: number
}

/** When the clocks of `timeZone` go back within `day`, or `null` on a day they do not. */
export function turnBackOf(day: InstantRange, timeZone: string): TurnBack | null {
  const offsetAt = (instant: number) => wallAsUtc(instant, timeZone) - instant
  if (day.end <= day.start || offsetAt(day.end - 1) >= offsetAt(day.start)) return null
  let before = day.start
  let after = day.end - 1
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2)
    if (offsetAt(middle) < offsetAt(day.start)) after = middle
    else before = middle
  }
  return { instant: after, from: clockMs(before, timeZone) + 1, to: clockMs(after, timeZone) }
}
