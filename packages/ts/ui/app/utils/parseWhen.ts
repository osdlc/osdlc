/**
 * Forgiving date-time parsing for the quick-entry timestamp fields.
 *
 * A capture screen asks for an instant several times a minute, and the person
 * is not going to type an ISO string. `parseWhen` reads the short forms people
 * actually type — `-1d`, `yesterday 7pm`, `19:30`, `2026-09-07T07:30` — and
 * emits ISO8601 UTC to the second, the shape the model stores.
 *
 * Everything is read in an IANA timezone, passed in rather than taken from the
 * machine, because the person's day boundary is the person's, not the
 * device's: `yesterday` at 21:30 in Chicago is a different UTC day from
 * `yesterday` at the same instant in Tokyo. The zone arithmetic runs on
 * `Intl.DateTimeFormat` parts, so there is no date library here.
 *
 * Relative offsets split by unit on purpose. `d` and `w` are CALENDAR steps —
 * the same wall clock, N days earlier — so `-1d` across a daylight-saving
 * change still lands at the same time of day. `s`, `m` and `h` are instant
 * steps, because an hour is an hour.
 *
 * An unknown `timezone` throws `RangeError` from `Intl`. That is a
 * programming error (the zone comes from stored person data, not from the
 * field), so it surfaces rather than degrading to UTC.
 *
 * Layer utils are auto-imported into every app that extends this layer, so
 * these names are unprefixed.
 *
 * @experimental
 */

import { daysInMonth, fromZoned, offsetAt, zonedParts, type WallClock } from './zoned/wallClock'

export interface ParseWhenOptions {
  /** IANA timezone the text is read in, e.g. `America/Chicago`. */
  timezone: string
  /** The instant `now`, the day words and the offsets count from. */
  now?: Date
}

/** `now`, or nothing at all, which a field treats the same way. */
const NOW = /^(?:now)?$/
/** `-1d`, `+2h`, `-30m`. Whole numbers only. */
const RELATIVE = /^([+-])(\d+)\s*([a-z]+)$/
/** `yesterday`, `yesterday 7pm`, `today 07:30`. */
const DAY_WORD = /^(today|yesterday|tomorrow)(?:\s+(.+))?$/
/** `7pm`, `7:05am`, `19:30`, `19:30:45`. */
const CLOCK = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?$/
/** `2026-09-07`, `2026-09-07T07:30`, `2026-09-07 07:30:15Z`, `…+02:00`. */
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(z|[+-]\d{2}:?\d{2})?$/

/** Seconds per relative unit; `d` and `w` are absent — they are calendar steps. */
const OFFSET_SECONDS: Record<string, number> = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
}

const DAY_MS = 86_400_000

/** Days per calendar unit. */
const OFFSET_DAYS: Record<string, number> = {
  d: 1,
  day: 1,
  days: 1,
  w: 7,
  wk: 7,
  wks: 7,
  week: 7,
  weeks: 7,
}

/**
 * `now`'s wall clock, `days` calendar days away, at the same clock time.
 *
 * `now`'s own offset is kept when the target wall clock exists at it, and
 * only otherwise resolved through `fromZoned`. In the repeated fall-back hour
 * that picks the occurrence matching `now` — so `today` is `now` itself,
 * not the first 01:30 an hour earlier.
 */
function stepDays(now: Date, days: number, timeZone: string): Date {
  // At the same offset, a calendar day is 24 hours.
  const sameOffset = new Date(now.getTime() + days * DAY_MS)
  if (offsetAt(sameOffset, timeZone) === offsetAt(now, timeZone)) return sameOffset
  const wall = zonedParts(now, timeZone)
  return fromZoned({ ...wall, day: wall.day + days }, timeZone)
}

/**
 * ISO8601 UTC to the second — the shape the model stores. `null` outside the
 * years 0100 to 9999, which a large typed offset can reach: a later year has no
 * four-digit form, and one before 0100 is a slip.
 */
function toIsoUtc(instant: Date): string | null {
  const year = instant.getUTCFullYear()
  return year >= 100 && year <= 9999 ? `${instant.toISOString().slice(0, 19)}Z` : null
}

/** Read a clock fragment onto `base`'s day; `null` when it is not a clock. */
function applyClock(base: WallClock, text: string): WallClock | null {
  const match = CLOCK.exec(text.trim())
  if (!match) return null
  const [, rawHour, rawMinute, rawSecond, meridiem] = match
  // A bare number is not a time. `7` in a field that also takes `-1d` and a
  // date is too ambiguous to guess at, so it takes a colon or an am/pm.
  if (!rawMinute && !meridiem) return null

  let hour = Number(rawHour)
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    if (meridiem === 'pm' && hour !== 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  } else if (hour > 23) {
    return null
  }

  const minute = rawMinute ? Number(rawMinute) : 0
  const second = rawSecond ? Number(rawSecond) : 0
  if (minute > 59 || second > 59) return null

  return { ...base, hour, minute, second }
}

/**
 * Read `text` as an instant, in the person's timezone, as ISO8601 UTC.
 *
 * Accepted, in the order they are tried:
 *
 * | text | meaning |
 * |---|---|
 * | *(empty)*, `now` | the current instant |
 * | `-1d`, `+2h`, `-30m`, `-1w` | offset from now |
 * | `yesterday`, `today 07:30`, `tomorrow 7pm` | that day, that clock time |
 * | `2026-09-07`, `2026-09-07T07:30`, `2026-09-07 07:30:15` | that wall clock in the zone |
 * | `2026-09-07T07:30:00Z`, `…+02:00` | already absolute; the zone is ignored |
 * | `7pm`, `19:30` | that clock time today, in the zone |
 *
 * A bare day word keeps the current clock time, so `yesterday` and `-1d` mean
 * the same thing. A wall clock that a daylight-saving change repeats is the
 * first of the two; one it skips moves forward by the gap, so 02:30 is 03:30.
 *
 * Returns `null` for anything else, and for a time outside the years 0100 to
 * 9999.
 */
export function parseWhen(text: string, options: ParseWhenOptions): string | null {
  const { timezone } = options
  const now = options.now ?? new Date()
  const cleaned = text.trim().toLowerCase()

  if (NOW.test(cleaned)) return toIsoUtc(now)

  const relative = RELATIVE.exec(cleaned)
  if (relative) {
    const [, sign, amount, unit = ''] = relative
    const magnitude = Number(amount) * (sign === '-' ? -1 : 1)
    // Own-property reads: `unit` is typed text, and a plain `[unit]` finds
    // `Object.prototype` names too, so `-1constructor` would throw instead of null.
    const seconds = Object.hasOwn(OFFSET_SECONDS, unit) ? OFFSET_SECONDS[unit] : undefined
    if (seconds !== undefined) return toIsoUtc(new Date(now.getTime() + magnitude * seconds * 1000))
    const days = Object.hasOwn(OFFSET_DAYS, unit) ? OFFSET_DAYS[unit] : undefined
    if (days === undefined) return null
    const step = magnitude * days
    // Checked before the zone is asked: `Intl` throws on an instant past what a Date can hold.
    if (toIsoUtc(new Date(now.getTime() + step * DAY_MS)) === null) return null
    return toIsoUtc(stepDays(now, step, timezone))
  }

  const dayWord = DAY_WORD.exec(cleaned)
  if (dayWord) {
    const [, word, clockText] = dayWord
    const shift = word === 'yesterday' ? -1 : word === 'tomorrow' ? 1 : 0
    if (!clockText) return toIsoUtc(stepDays(now, shift, timezone))
    const today = zonedParts(now, timezone)
    const onDay: WallClock = { ...today, day: today.day + shift }
    const withClock = applyClock(onDay, clockText)
    return withClock ? toIsoUtc(fromZoned(withClock, timezone)) : null
  }

  const iso = ISO.exec(cleaned)
  if (iso) {
    const [, year, month, day, hour, minute, second, zoneSuffix] = iso
    // Range-checked rather than left to `Date.UTC`, which happily normalises
    // month 13 into next January (or Feb 30 into March 2) and would turn a
    // typo into a plausible date.
    const inRange =
      Number(year) >= 100 &&
      Number(month) >= 1 &&
      Number(month) <= 12 &&
      Number(day) >= 1 &&
      Number(day) <= daysInMonth(Number(year), Number(month)) &&
      Number(hour ?? 0) <= 23 &&
      Number(minute ?? 0) <= 59 &&
      Number(second ?? 0) <= 59
    if (!inRange) return null
    if (zoneSuffix) {
      // Rebuilt rather than handed to `new Date(text)`: the text was folded to
      // lower case above, and the spec's format wants an upper-case `T` and
      // `Z`. Engines are lenient about that; rebuilding does not depend on it.
      const designator =
        zoneSuffix === 'z' ? 'Z' : zoneSuffix.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')
      const absolute = new Date(
        `${year}-${month}-${day}T${(hour ?? '00').padStart(2, '0')}:${minute ?? '00'}:${second ?? '00'}${designator}`,
      )
      return toIsoUtc(absolute)
    }
    return toIsoUtc(
      fromZoned(
        {
          year: Number(year),
          month: Number(month),
          day: Number(day),
          hour: hour ? Number(hour) : 0,
          minute: minute ? Number(minute) : 0,
          second: second ? Number(second) : 0,
        },
        timezone,
      ),
    )
  }

  const clockToday = applyClock(zonedParts(now, timezone), cleaned)
  return clockToday ? toIsoUtc(fromZoned(clockToday, timezone)) : null
}

/**
 * An ISO instant as the wall clock it shows in `timezone`: `YYYY-MM-DD HH:MM`,
 * with `:SS` appended when the seconds are not zero.
 *
 * The inverse of `parseWhen` for the shape a field displays — `parseWhen`
 * reads this string back to the same instant, so a `DsDateTimeInput` can
 * rewrite the field with the parsed value without changing it. The one
 * exception is the repeated fall-back hour: its wall clock names two
 * instants and `parseWhen` reads the first, so the second comes back an hour
 * early. `DsDateTimeInput` therefore never reads back text nobody typed.
 *
 * Returns an empty string for an unparseable instant, so a field never shows
 * `Invalid Date`.
 */
export function formatZonedWhen(iso: string, timezone: string): string {
  const instant = new Date(iso)
  if (Number.isNaN(instant.getTime())) return ''
  const wall = zonedParts(instant, timezone)
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  const seconds = wall.second === 0 ? '' : `:${pad(wall.second)}`
  return `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)} ${pad(wall.hour)}:${pad(wall.minute)}${seconds}`
}
