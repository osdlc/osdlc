/**
 * Arithmetic on days. A day is a string, `YYYY-MM-DD`: a calendar date with no time zone. The
 * arithmetic runs in UTC, where every day has 24 hours, so a clock change cannot move a date.
 */

/**
 * The day a week starts on, numbered as `Date.prototype.getDay` does: 0 is Sunday, 1 is Monday.
 *
 * @experimental
 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

const DAY_MS = 86_400_000
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** Whether `value` has the shape of a day, whether or not the calendar has that day. */
export const hasDayShape = (value: string): boolean => DAY.test(value)

/** Midnight UTC of `value`, or `null` when it is not a day the calendar has. */
function readDay(value: string): number | null {
  const match = DAY.exec(value)
  if (!match) return null
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return fromUtc(ms) === value ? ms : null
}

function toUtc(day: string): number {
  const ms = readDay(day)
  if (ms === null) throw new RangeError(`Not a day (YYYY-MM-DD): ${day}`)
  return ms
}

/**
 * Whether `value` is a day the calendar has: `2028-02-29` is, `2026-02-30` is not.
 *
 * @experimental
 */
export const isDay = (value: unknown): value is string =>
  typeof value === 'string' && readDay(value) !== null

/** Throws a `RangeError` unless each of `days` is a day the calendar has. */
export function requireDays(days: readonly string[]): void {
  for (const day of days) toUtc(day)
}

/**
 * The day `count` days after `day`, or before it when `count` is negative.
 *
 * @experimental
 */
export const addDays = (day: string, count: number): string => fromUtc(toUtc(day) + count * DAY_MS)

/**
 * The day `count` months after `day`. It keeps the day of the month, or takes the last day of a
 * month that is too short: a month after 31 January is 28 or 29 February.
 *
 * @experimental
 */
export function addMonths(day: string, count: number): string {
  const from = new Date(toUtc(day))
  const year = from.getUTCFullYear()
  const month = from.getUTCMonth() + count
  const lastDate = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return fromUtc(Date.UTC(year, month, Math.min(from.getUTCDate(), lastDate)))
}

/**
 * Whole days from `from` to `to`; negative when `to` is earlier.
 *
 * @experimental
 */
export const daysBetween = (from: string, to: string): number =>
  Math.round((toUtc(to) - toUtc(from)) / DAY_MS)

/**
 * `count` days in a row, the first of them `start`.
 *
 * @experimental
 */
export function daysFrom(start: string, count: number): string[] {
  requireDays([start])
  return Array.from({ length: count }, (_, i) => addDays(start, i))
}

/**
 * The day of the week of `day`, 0 for Sunday.
 *
 * @experimental
 */
export const weekdayOf = (day: string): Weekday => new Date(toUtc(day)).getUTCDay() as Weekday

/**
 * The first day of the week that holds `day`.
 *
 * @experimental
 */
export const startOfWeek = (day: string, weekStartsOn: Weekday): string =>
  addDays(day, -((weekdayOf(day) - weekStartsOn + 7) % 7))

/**
 * The first day of the month that holds `day`.
 *
 * @experimental
 */
export const startOfMonth = (day: string): string => `${addDays(day, 0).slice(0, 7)}-01`

/**
 * The day weeks start on where `locale` is used; the runtime's own locale by default. Monday when
 * the runtime has no week data for locales, or cannot read `locale`.
 *
 * @experimental
 */
export function localeWeekStart(locale?: string): Weekday {
  type WeekInfo = { firstDay: number }
  try {
    const info = new Intl.Locale(
      locale ?? new Intl.DateTimeFormat().resolvedOptions().locale,
    ) as Intl.Locale & { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo }
    // `Intl` numbers Monday 1 to Sunday 7.
    return (((info.getWeekInfo?.() ?? info.weekInfo)?.firstDay ?? 1) % 7) as Weekday
  } catch {
    return 1
  }
}
