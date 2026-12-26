/** Where a day's events, hours and current time sit on a vertical time grid, in pixels. */
import type { CalendarEvent, EventSegment } from './events.ts'
import {
  clockMs,
  DAY_HOURS,
  dayBounds,
  HOUR_MS,
  instantAt,
  type InstantRange,
  turnBackOf,
} from './zone.ts'

/**
 * Hours on the clock, 0 to 24.
 *
 * @experimental
 */
export interface HourWindow {
  from: number
  to: number
}

/**
 * One day's column. Give the same grid to every function here, so what they place lines up.
 *
 * @experimental
 */
export interface DayGrid {
  day: string
  timeZone: string
  /** Pixels per hour. */
  hourPx: number
  /** The hours that show; the whole day by default. */
  hours?: HourWindow | undefined
  /**
   * What the height means on a day that changes the clocks.
   *
   * - `'elapsed'`, the default: time that passes, so the day has 23 or 25 rows and each event is as
   *   tall as it is long.
   * - `'clock'`: what the clock reads, so every day has the same rows. Use it when several days
   *   share one column of hour labels.
   */
  scale?: 'elapsed' | 'clock' | undefined
}

/** A grid as milliseconds from its top edge. */
interface Scale {
  /** The height of the grid. */
  length: number
  /** The instants of the day; outside them `offset` has no meaning. */
  dayStart: number
  dayEnd: number
  offset(instant: number): number
  /** The stretch of the grid that a span within the day covers. */
  stretch(span: InstantRange): InstantRange
}

function shownHours({ hours }: DayGrid): HourWindow {
  const within = (hour: number, least: number) => Math.min(DAY_HOURS, Math.max(least, hour))
  const from = within(hours?.from ?? 0, 0)
  return { from, to: within(hours?.to ?? DAY_HOURS, from) }
}

function scaleOf(grid: DayGrid): Scale {
  const { day, timeZone } = grid
  const { from, to } = shownHours(grid)
  const { start: dayStart, end: dayEnd } = dayBounds(day, timeZone)
  if (grid.scale === 'clock') {
    const offset = (instant: number) =>
      (instant >= dayEnd ? DAY_HOURS * HOUR_MS : clockMs(instant, timeZone)) - from * HOUR_MS
    const turn = turnBackOf({ start: dayStart, end: dayEnd }, timeZone)
    return {
      length: (to - from) * HOUR_MS,
      dayStart,
      dayEnd,
      offset,
      stretch: ({ start, end }) => {
        const read = { start: offset(start), end: offset(end) }
        if (!turn || start >= turn.instant || end < turn.instant) return read
        // The clocks go back during the span, so it covers all they read before and after that.
        const reached = Math.max(read.end, turn.from - from * HOUR_MS)
        if (end === turn.instant) return { start: read.start, end: reached }
        return { start: Math.min(read.start, turn.to - from * HOUR_MS), end: reached }
      },
    }
  }
  const start = instantAt(day, from * 60, timeZone)
  const end = to === DAY_HOURS ? dayEnd : instantAt(day, to * 60, timeZone)
  return {
    length: Math.max(0, end - start),
    dayStart,
    dayEnd,
    offset: (instant) => instant - start,
    stretch: (span) => ({ start: span.start - start, end: span.end - start }),
  }
}

/**
 * The height of the grid.
 *
 * @experimental
 */
export const gridHeight = (grid: DayGrid): number => (scaleOf(grid).length / HOUR_MS) * grid.hourPx

/**
 * A line of the grid, one an hour from its top.
 *
 * @experimental
 */
export interface HourRow {
  /**
   * Milliseconds since the epoch. With the clock scale, the row of an hour the clocks skip has the
   * instant of the row after it, so key rows by `top` and not by this.
   */
  instant: number
  /** What the clock reads at the line. `minute` is not 0 after a clock change of half an hour. */
  hour: number
  minute: number
  top: number
}

/**
 * The hour lines of the grid. With the elapsed scale, an hour the clocks skip has no line and one
 * they repeat has two.
 *
 * @experimental
 */
export function hourRows(grid: DayGrid): HourRow[] {
  const { day, timeZone, hourPx } = grid
  const { from } = shownHours(grid)
  const { length } = scaleOf(grid)
  const start = instantAt(day, from * 60, timeZone)
  return Array.from({ length: Math.ceil(length / HOUR_MS) }, (_, i) => {
    const minutes = (from + i) * 60
    const instant = grid.scale === 'clock' ? instantAt(day, minutes, timeZone) : start + i * HOUR_MS
    const read = grid.scale === 'clock' ? minutes : Math.floor(clockMs(instant, timeZone) / 60_000)
    return { instant, hour: Math.floor(read / 60), minute: read % 60, top: i * hourPx }
  })
}

/**
 * How far down the grid `now` is, or `null` on another day or outside the hours that show.
 *
 * @experimental
 */
export function nowLine(now: number, grid: DayGrid): number | null {
  const scale = scaleOf(grid)
  if (now < scale.dayStart || now >= scale.dayEnd) return null
  const offset = scale.offset(now)
  return offset >= 0 && offset < scale.length ? (offset / HOUR_MS) * grid.hourPx : null
}

/** A box in a day's column. Its left edge is `lane / lanes` of the column's width. */
interface GridBox {
  top: number
  height: number
  /** The box's place among those side by side, from 0. */
  lane: number
  /** How many lanes the width is shared between here. */
  lanes: number
}

/**
 * An event placed in the grid of one day.
 *
 * @experimental
 */
export interface PlacedEvent<E extends CalendarEvent = CalendarEvent> extends GridBox {
  event: E
  /** The event began before the top of the grid. */
  clippedTop: boolean
  /** The event goes on past the bottom of the grid. */
  clippedBottom: boolean
}

/**
 * Events with no lane of their own, for one "+N" box.
 *
 * @experimental
 */
export interface FoldedEvents<E extends CalendarEvent = CalendarEvent> extends GridBox {
  events: E[]
}

/**
 * Options of `layoutDay`.
 *
 * @experimental
 */
export interface DayLayoutOptions {
  /** The least height of a box. 18 by default; WCAG 2.2 asks for 24 for something to press. */
  minHeightPx?: number | undefined
  /** The most lanes side by side; events past them fold. No limit by default. */
  maxLanes?: number | undefined
}

/**
 * What `layoutDay` returns.
 *
 * @experimental
 */
export interface DayLayout<E extends CalendarEvent = CalendarEvent> {
  /** The events that are drawn, from the top down. */
  events: PlacedEvent<E>[]
  /** The "+N" boxes, from the top down. Empty unless `maxLanes` is set. */
  folds: FoldedEvents<E>[]
}

/** A segment as it is drawn: `start` and `end` are milliseconds from the top of the grid. */
interface Block<E extends CalendarEvent> {
  segment: EventSegment<E>
  start: number
  end: number
  clippedTop: boolean
  clippedBottom: boolean
  lane: number
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }): boolean =>
  a.start < b.end && b.start < a.end

/** The segments that show in the grid, cut to it and no shorter than `least`, in drawing order. */
function visibleBlocks<E extends CalendarEvent>(
  segments: readonly EventSegment<E>[],
  scale: Scale,
  least: number,
): Block<E>[] {
  const blocks: Block<E>[] = []
  for (const segment of segments) {
    const { start: from, end: to } = scale.stretch(segment)
    if (from >= scale.length || (to === from ? from < 0 : to <= 0)) continue
    const end = Math.min(to, scale.length)
    // An event too near the bottom for the least height moves up to end there.
    const start = Math.min(Math.max(from, 0), scale.length - least)
    blocks.push({
      segment,
      start,
      end: Math.max(end, start + least),
      clippedTop: segment.startsBefore || from < 0,
      clippedBottom: segment.endsAfter || to > scale.length,
      lane: 0,
    })
  }
  return blocks.sort((a, b) => a.start - b.start || b.end - a.end)
}

/** Groups of blocks joined by overlaps, each block in the first lane that is free where it starts. */
function clustersOf<E extends CalendarEvent>(blocks: readonly Block<E>[]): Block<E>[][] {
  const clusters: Block<E>[][] = []
  let laneEnds: number[] = []
  for (const block of blocks) {
    if (laneEnds.every((end) => end <= block.start)) {
      laneEnds = []
      clusters.push([])
    }
    const free = laneEnds.findIndex((end) => end <= block.start)
    block.lane = free < 0 ? laneEnds.length : free
    laneEnds[block.lane] = block.end
    clusters.at(-1)?.push(block)
  }
  return clusters
}

/**
 * Places one day's segments, from `splitByDay`, on its grid. Events that overlap get lanes side by
 * side; events outside the hours that show are left out.
 *
 * With `maxLanes`, events that need a lane past the last fold into "+N" boxes in the last lane, and
 * so does an event in the last lane that would share its place with one of them.
 *
 * @experimental
 */
export function layoutDay<E extends CalendarEvent>(
  segments: readonly EventSegment<E>[],
  grid: DayGrid,
  options: DayLayoutOptions = {},
): DayLayout<E> {
  const layout: DayLayout<E> = { events: [], folds: [] }
  const scale = scaleOf(grid)
  if (scale.length === 0) return layout
  const toPx = (ms: number) => (ms / HOUR_MS) * grid.hourPx
  const least = Math.min(((options.minHeightPx ?? 18) / grid.hourPx) * HOUR_MS, scale.length)
  const maxLanes = Math.max(1, Math.floor(options.maxLanes ?? Infinity))

  for (const cluster of clustersOf(visibleBlocks(segments, scale, least))) {
    const lanes = Math.min(Math.max(...cluster.map((block) => block.lane)) + 1, maxLanes)
    const lastLane = lanes - 1
    const past = cluster.filter((block) => block.lane > lastLane)
    let fold: { end: number; events: E[] } | undefined
    for (const block of cluster) {
      const { segment, start, end, lane, clippedTop, clippedBottom } = block
      const folded =
        lane > lastLane || (lane === lastLane && past.some((other) => overlaps(block, other)))
      if (!folded) {
        const box = { top: toPx(start), height: toPx(end - start), lane, lanes }
        layout.events.push({ event: segment.event, ...box, clippedTop, clippedBottom })
        continue
      }
      // A box takes every folded event that starts beside it. It is as tall as the shortest event,
      // so it ends within the first of them and cannot cover a drawn one.
      if (!fold || start >= fold.end) {
        fold = { end: start + least, events: [] }
        const box = { top: toPx(start), height: toPx(least), lane: lastLane, lanes }
        layout.folds.push({ events: fold.events, ...box })
      }
      fold.events.push(segment.event)
    }
  }
  return layout
}
