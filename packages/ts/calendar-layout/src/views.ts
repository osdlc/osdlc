/** Which days a calendar view shows, and how it moves to the ones before and after. */
import {
  addDays,
  addMonths,
  daysFrom,
  requireDays,
  startOfMonth,
  startOfWeek,
  type Weekday,
} from './days.ts'

/**
 * The views that `viewDays`, `shiftAnchor` and `viewHolds` know.
 *
 * @experimental
 */
export type CalendarView = 'day' | 'week' | 'month' | 'agenda'

/**
 * How long a week and an agenda are, and the day a week starts on.
 *
 * @experimental
 */
export interface ViewOptions {
  /** The first day of a week; Monday by default. See `localeWeekStart`. */
  weekStartsOn?: Weekday | undefined
  /**
   * How many days the week view shows, 7 by default. Seven are a whole week; any other number, such
   * as 3 on a narrow screen, starts on the anchor.
   */
  weekDays?: number | undefined
  /** How many days the agenda shows, 14 by default. */
  agendaDays?: number | undefined
}

/** A month is always six weeks, so its grid keeps one height. */
const MONTH_WEEKS = 6

const atLeastOne = (count: number) => Math.max(1, Math.floor(count))
const weekLength = (options: ViewOptions) => atLeastOne(options.weekDays ?? 7)
const agendaLength = (options: ViewOptions) => atLeastOne(options.agendaDays ?? 14)

/**
 * A day in a month grid.
 *
 * @experimental
 */
export interface MonthDay {
  day: string
  /** `false` for the days of the months before and after that fill the grid. */
  inMonth: boolean
}

/**
 * The six weeks that show the month of `anchor`, each a row of seven days.
 *
 * @experimental
 */
export function monthGrid(anchor: string, weekStartsOn: Weekday = 1): MonthDay[][] {
  const start = startOfWeek(startOfMonth(anchor), weekStartsOn)
  return Array.from({ length: MONTH_WEEKS }, (_, week) =>
    daysFrom(addDays(start, week * 7), 7).map((day) => ({
      day,
      inMonth: day.slice(0, 7) === anchor.slice(0, 7),
    })),
  )
}

/**
 * The days `view` shows when it is at `anchor`. A month includes the days that fill its grid.
 *
 * @experimental
 */
export function viewDays(view: CalendarView, anchor: string, options: ViewOptions = {}): string[] {
  const weekStartsOn = options.weekStartsOn ?? 1
  switch (view) {
    case 'day':
      return daysFrom(anchor, 1)
    case 'week': {
      const count = weekLength(options)
      return daysFrom(count === 7 ? startOfWeek(anchor, weekStartsOn) : anchor, count)
    }
    case 'month':
      return daysFrom(startOfWeek(startOfMonth(anchor), weekStartsOn), MONTH_WEEKS * 7)
    case 'agenda':
      return daysFrom(anchor, agendaLength(options))
  }
}

/**
 * The anchor `count` pages after `anchor`, or before it when `count` is negative. A month keeps the
 * day of the month where it can: see `addMonths`.
 *
 * @experimental
 */
export function shiftAnchor(
  view: CalendarView,
  anchor: string,
  count: number,
  options: ViewOptions = {},
): string {
  switch (view) {
    case 'day':
      return addDays(anchor, count)
    case 'week':
      return addDays(anchor, count * weekLength(options))
    case 'month':
      return addMonths(anchor, count)
    case 'agenda':
      return addDays(anchor, count * agendaLength(options))
  }
}

/**
 * Whether `view` at `anchor` is the page that `day` belongs to, such as today. For a month that is
 * the month itself, not the days that fill its grid.
 *
 * @experimental
 */
export function viewHolds(
  view: CalendarView,
  anchor: string,
  day: string,
  options: ViewOptions = {},
): boolean {
  requireDays([day])
  if (view === 'month') return startOfMonth(anchor) === startOfMonth(day)
  return viewDays(view, anchor, options).includes(day)
}
