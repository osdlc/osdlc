/**
 * zone — wall-clock <-> instant conversion for one IANA zone, via `Intl`.
 *
 * A "naive" time is a wall-clock reading encoded as if it were UTC
 * (`Date.UTC(year, month, day, hour, minute)`), so calendar arithmetic on it
 * never meets a daylight-saving jump. All values are epoch milliseconds at
 * minute granularity. `tz` undefined means the machine's zone.
 *
 * No clock is read, but two ambient inputs exist: `Intl`'s tz database, and,
 * when `tz` is undefined, the machine zone (`TZ` / the OS), which is resolved
 * on every call so a changed `TZ` is seen (only the formatter for each
 * resolved zone name is cached).
 */

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string | undefined): Intl.DateTimeFormat {
  const zone = tz ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
  let f = formatters.get(zone)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
    formatters.set(zone, f)
  }
  return f
}

/**
 * Throws a `RangeError` for an unknown zone name.
 *
 * @experimental
 */
export function assertZone(tz: string | undefined): void {
  formatter(tz)
}

const EARLIEST = Date.UTC(1000, 0, 1)
const LATEST = Date.UTC(10000, 0, 1)

/** Throws a `RangeError` for a time that is not a number, or not in the years 1000 to 9999. */
export function assertInstant(instant: number, what: string): void {
  if (!(instant >= EARLIEST && instant < LATEST))
    throw new RangeError(`${what} is not a valid time`)
}

/** The wall-clock reading of `instant` in `tz`, as a naive time. */
export function naiveOf(instant: number, tz: string | undefined): number {
  const f: Record<string, number> = {}
  for (const p of formatter(tz).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') f[p.type] = Number(p.value)
  }
  return Date.UTC(f.year!, f.month! - 1, f.day!, f.hour!, f.minute!)
}

function offsetAt(instant: number, tz: string | undefined): number {
  return naiveOf(instant, tz) - Math.floor(instant / MINUTE) * MINUTE
}

/**
 * Every instant a naive wall-clock time happens in `tz`, ascending.
 *
 * A reading that occurs twice (fall back) yields both instants. A reading
 * that does not exist (spring forward) yields one: the first valid minute
 * after the gap.
 */
export function instantsOf(naive: number, tz: string | undefined): number[] {
  const before = offsetAt(naive - DAY, tz)
  const after = offsetAt(naive + DAY, tz)
  const valid: number[] = []
  for (const o of new Set([before, after])) {
    const t = naive - o
    if (offsetAt(t, tz) === o) valid.push(t)
  }
  if (valid.length > 0) return valid.sort((a, b) => a - b)
  // In a gap (spring forward, so `after > before`): bisect (minute steps) for
  // the first instant already on the later offset.
  let lo = naive - after // still on the earlier offset
  let hi = naive - before // already on the later offset
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / MINUTE / 2) * MINUTE
    if (offsetAt(mid, tz) === after) hi = mid
    else lo = mid
  }
  return [hi]
}

/** The offset (naive minus instant, ms) of `tz` at `instant`. */
export function offsetOf(instant: number, tz: string | undefined): number {
  return offsetAt(instant, tz)
}
