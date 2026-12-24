/**
 * Wall-clock arithmetic in an IANA zone, shared by `parseWhen.ts` and
 * `propertyDate.ts` so the daylight-saving and calendar rules live once.
 *
 * In a subdirectory with no `index.ts` on purpose: Nuxt auto-imports only the
 * top level of `utils/`, so these internal names do not become unprefixed
 * globals in every app that extends the layer. Import them by path.
 */

export interface WallClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const DAY_MS = 86_400_000

/**
 * `wall` read as if it were UTC, in milliseconds. Out-of-range fields roll over: a day of 0 or 32 is
 * a day in the month before or after. Not `Date.UTC`, which reads the years 0 to 99 as 1900 to 1999.
 */
function utcMs(wall: WallClock): number {
  const date = new Date(0)
  date.setUTCFullYear(wall.year, wall.month - 1, wall.day)
  return date.setUTCHours(wall.hour, wall.minute, wall.second)
}

/** The wall clock an instant shows in `timeZone`. */
export function zonedParts(instant: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0')
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  }
}

/** `timeZone`'s offset from UTC at `instant`, in milliseconds. */
export function offsetAt(instant: Date, timeZone: string): number {
  return utcMs(zonedParts(instant, timeZone)) - instant.getTime()
}

/**
 * The instant a wall clock names in `timeZone`.
 *
 * A wall clock that shows twice, in the repeated hour of a fall-back change, is
 * the first of the two. One that never shows, in the gap of a spring-forward
 * change, moves forward by the length of the gap: 02:30 becomes 03:30.
 * Out-of-range fields roll over, so a day of 0 or 32 is fine.
 */
export function fromZoned(wall: WallClock, timeZone: string): Date {
  const asUtc = utcMs(wall)
  // The offsets a day either side: no zone is a day from UTC, so a change near this wall clock
  // falls between the two.
  const before = offsetAt(new Date(asUtc - DAY_MS), timeZone)
  const after = offsetAt(new Date(asUtc + DAY_MS), timeZone)
  const larger = new Date(asUtc - Math.max(before, after))
  const smaller = new Date(asUtc - Math.min(before, after))
  // The larger offset gives the earlier instant. When neither gives this wall clock back it is in a
  // gap; a gap raises the offset, so the smaller one is the offset before the change.
  return offsetAt(larger, timeZone) === asUtc - larger.getTime() ? larger : smaller
}

/** Days in `month` (1-12) of `year`, proleptic Gregorian. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}
