/** Which days an event falls on, and the piece of it that belongs to each day. */
import { addDays, hasDayShape, isDay, requireDays } from './days.ts'
import { DAY_HOURS, dayAt, dayBounds, HOUR_MS } from './zone.ts'

/**
 * What the layout reads of an event. Yours can have any other fields, and come back as they are.
 *
 * @experimental
 */
export interface CalendarEvent {
  /** An ISO 8601 time with an offset or `Z`. For an all-day event, preferably a day, `YYYY-MM-DD`. */
  start: string
  /** When the event is over: the first instant, or for an all-day event the first day, after it. */
  end: string
  allDay?: boolean | undefined
}

/** The start and end as instants, or `null` when either cannot be read. An end before the start is the start. */
function readInstants(event: CalendarEvent): { start: number; end: number } | null {
  const start = Date.parse(event.start)
  const end = Date.parse(event.end)
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  return { start, end: Math.max(start, end) }
}

/**
 * Whether an event is drawn as a bar across days, above a time grid, and not as a block in it: it is
 * all-day, or lasts 24 hours or more.
 *
 * @experimental
 */
export function isBanner(event: CalendarEvent): boolean {
  if (event.allDay) return true
  const at = readInstants(event)
  return at !== null && at.end - at.start >= DAY_HOURS * HOUR_MS
}

/**
 * The first and the last day an event touches in `timeZone`, or `null` when its start or end cannot
 * be read. An all-day event given as days keeps them in every time zone.
 *
 * @experimental
 */
export function eventDays(
  event: CalendarEvent,
  timeZone: string,
): { first: string; last: string } | null {
  if (event.allDay && hasDayShape(event.start)) {
    if (!isDay(event.start) || !isDay(event.end)) return null
    const last = addDays(event.end, -1)
    return { first: event.start, last: last < event.start ? event.start : last }
  }
  const at = readInstants(event)
  if (!at) return null
  const first = dayAt(at.start, timeZone)
  return { first, last: at.end > at.start ? dayAt(at.end - 1, timeZone) : first }
}

/**
 * The part of an event that falls on one day.
 *
 * @experimental
 */
export interface EventSegment<E extends CalendarEvent = CalendarEvent> {
  event: E
  /** Milliseconds since the epoch, within the day. */
  start: number
  end: number
  /** The event began on an earlier day. */
  startsBefore: boolean
  /** The event goes on into a later day. */
  endsAfter: boolean
}

/**
 * What `splitByDay` returns for one day.
 *
 * @experimental
 */
export interface DayEvents<E extends CalendarEvent = CalendarEvent> {
  day: string
  /** The events for the row above the time grid: see `isBanner`. */
  banners: E[]
  /** The parts of the other events that fall on this day, for `layoutDay`. */
  segments: EventSegment<E>[]
}

/**
 * The events of each of `days`, cut at midnight in `timeZone`. An event whose start or end cannot
 * be read is left out.
 *
 * @experimental
 */
export function splitByDay<E extends CalendarEvent>(
  events: readonly E[],
  days: readonly string[],
  timeZone: string,
): DayEvents<E>[] {
  const slices = days.map((day) => ({
    ...dayBounds(day, timeZone),
    result: { day, banners: [], segments: [] } as DayEvents<E>,
  }))
  for (const event of events) {
    if (isBanner(event)) {
      const range = eventDays(event, timeZone)
      for (const { result } of slices) {
        if (range && range.first <= result.day && result.day <= range.last)
          result.banners.push(event)
      }
      continue
    }
    const at = readInstants(event)
    if (!at) continue
    for (const slice of slices) {
      const inside =
        at.end === at.start
          ? at.start >= slice.start && at.start < slice.end
          : at.start < slice.end && at.end > slice.start
      if (!inside) continue
      slice.result.segments.push({
        event,
        start: Math.max(at.start, slice.start),
        end: Math.min(at.end, slice.end),
        startsBefore: at.start < slice.start,
        endsAfter: at.end > slice.end,
      })
    }
  }
  return slices.map((slice) => slice.result)
}

/**
 * The events that touch each of `days`, for a list or a row of dots per day. An event of several
 * days is listed under each of them.
 *
 * @experimental
 */
export function eventsByDay<E extends CalendarEvent>(
  events: readonly E[],
  days: readonly string[],
  timeZone: string,
): Map<string, E[]> {
  requireDays(days)
  const byDay = new Map<string, E[]>(days.map((day) => [day, []]))
  for (const event of events) {
    const range = eventDays(event, timeZone)
    if (!range) continue
    for (const [day, list] of byDay) {
      if (range.first <= day && day <= range.last) list.push(event)
    }
  }
  return byDay
}
