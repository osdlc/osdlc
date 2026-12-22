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
  const wall = zonedParts(instant, timeZone)
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  return asUtc - instant.getTime()
}

/**
 * The instant a wall clock names in `timeZone`.
 *
 * Two passes: the first offset is read at the wrong instant (the wall clock
 * read as if it were UTC), which is only wrong when the guess lands on the
 * far side of a daylight-saving change; the second pass reads the offset at
 * the corrected instant and settles it. Out-of-range fields are fine —
 * `Date.UTC` normalises a day of 0 or 32.
 */
export function fromZoned(wall: WallClock, timeZone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  const firstPass = new Date(asUtc - offsetAt(new Date(asUtc), timeZone))
  return new Date(asUtc - offsetAt(firstPass, timeZone))
}

/** Days in `month` (1-12) of `year`, proleptic Gregorian. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}
