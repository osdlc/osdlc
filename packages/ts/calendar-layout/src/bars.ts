/** Events as horizontal bars across a row of days: a week of a month, or the all-day row. */
import { daysBetween, requireDays } from './days.ts'
import { type CalendarEvent, eventDays } from './events.ts'

/**
 * An event placed as a bar across days.
 *
 * @experimental
 */
export interface EventBar<E extends CalendarEvent = CalendarEvent> {
  event: E
  /** The index in the row of the first day the bar covers. */
  column: number
  /** How many days of the row it covers. */
  span: number
  /** The bar's place from the top, from 0. */
  lane: number
  /** The event began before the row's first day. */
  startsBefore: boolean
  /** The event goes on past the row's last day. */
  endsAfter: boolean
}

/**
 * What `layoutBars` returns.
 *
 * @experimental
 */
export interface BarLayout<E extends CalendarEvent = CalendarEvent> {
  bars: EventBar<E>[]
  /** How many lanes the bars take. */
  lanes: number
  /** For each day of the row, how many of its events have no bar: the N of "+N more". */
  hidden: number[]
}

/**
 * Options of `layoutBars`.
 *
 * @experimental
 */
export interface BarOptions {
  /**
   * The most lines a day has room for; no limit by default. A day with more events than that keeps
   * its last line free for "+N more".
   */
  maxLanes?: number | undefined
}

/**
 * Lays events out as bars over `days`, which must be days in a row.
 *
 * @experimental
 */
export function layoutBars<E extends CalendarEvent>(
  events: readonly E[],
  days: readonly string[],
  timeZone: string,
  { maxLanes = Infinity }: BarOptions = {},
): BarLayout<E> {
  requireDays(days)
  const layout: BarLayout<E> = { bars: [], lanes: 0, hidden: days.map(() => 0) }
  const rowFirst = days[0]
  const rowLast = days.at(-1)
  if (rowFirst === undefined || rowLast === undefined) return layout

  const candidates: { bar: EventBar<E>; startsAt: number }[] = []
  for (const event of events) {
    const range = eventDays(event, timeZone)
    if (!range || range.first > rowLast || range.last < rowFirst) continue
    const column = Math.max(0, daysBetween(rowFirst, range.first))
    const lastColumn = Math.min(days.length - 1, daysBetween(rowFirst, range.last))
    candidates.push({
      bar: {
        event,
        column,
        span: lastColumn - column + 1,
        lane: 0,
        startsBefore: range.first < rowFirst,
        endsAfter: range.last > rowLast,
      },
      startsAt: Date.parse(event.start),
    })
  }
  candidates.sort(
    (a, b) =>
      a.bar.column - b.bar.column ||
      b.bar.span - a.bar.span ||
      Number(b.bar.event.allDay ?? false) - Number(a.bar.event.allDay ?? false) ||
      a.startsAt - b.startsAt,
  )

  // Bars come in order of their first column, so a lane is free once its last bar has ended.
  const laneEnds: number[] = []
  const placed = candidates.map(({ bar }) => {
    const free = laneEnds.findIndex((end) => end <= bar.column)
    bar.lane = free < 0 ? laneEnds.length : free
    laneEnds[bar.lane] = bar.column + bar.span
    return bar
  })

  const covers = (bar: EventBar<E>, column: number) =>
    column >= bar.column && column < bar.column + bar.span
  const overfull = days.map((_, i) => placed.filter((bar) => covers(bar, i)).length > maxLanes)
  for (const bar of placed) {
    const room = overfull.some((full, i) => full && covers(bar, i)) ? maxLanes - 1 : maxLanes
    if (bar.lane < room) {
      layout.bars.push(bar)
      layout.lanes = Math.max(layout.lanes, bar.lane + 1)
    } else {
      layout.hidden = layout.hidden.map((count, i) => (covers(bar, i) ? count + 1 : count))
    }
  }
  return layout
}
